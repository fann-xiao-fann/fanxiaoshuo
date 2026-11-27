import { and, asc, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { storyLedgerEntries } from '../../db/schema.js';
import { mapStoryLedgerEntryRow } from '../../mapping/rows.js';
import type {
  StoryLedgerEntryRecord,
  StoryLedgerListFilter,
  StoryLedgerRepository,
  UpdateStoryLedgerEntryRecordPatch,
  UpsertStoryLedgerEntryRecordInput,
} from '../types.js';

/**
 * LIKE 通配符转义（PostgreSQL `LIKE` / `ILIKE` 默认以反斜杠为转义符）。
 * 防止用户输入的 `%` / `_` 被当作通配符而扩大匹配范围。
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * Drizzle 实现的人物状态 / 伏笔账本仓储。
 *
 * 契约要点（与内存测试实现逐条对齐）：
 * - 列表按 `updatedAt DESC, entityName ASC` 排序；
 * - `q` 在 `entity_name` / `summary` / `evidence` 上做大小写不敏感模糊匹配；
 * - `upsert` 以 `(book_id, entry_type, entity_name)` 唯一索引冲突键幂等更新，
 *   人工维护与 AI 校准共用同一行，绝不产生重复脏行。
 */
export function createDrizzleStoryLedgerRepository(db: Database): StoryLedgerRepository {
  return {
    async listByBook(bookId: string, filter: StoryLedgerListFilter = {}) {
      const conditions: SQL[] = [eq(storyLedgerEntries.bookId, bookId)];

      if (filter.entryType !== undefined) {
        conditions.push(eq(storyLedgerEntries.entryType, filter.entryType));
      }
      if (filter.status !== undefined) {
        conditions.push(eq(storyLedgerEntries.status, filter.status));
      }

      const keyword = filter.q?.trim() ?? '';
      if (keyword.length > 0) {
        const pattern = `%${escapeLikePattern(keyword)}%`;
        const match = or(
          ilike(storyLedgerEntries.entityName, pattern),
          ilike(storyLedgerEntries.summary, pattern),
          ilike(storyLedgerEntries.evidence, pattern),
        );
        if (match) {
          conditions.push(match);
        }
      }

      const rows = await db
        .select()
        .from(storyLedgerEntries)
        .where(and(...conditions))
        .orderBy(desc(storyLedgerEntries.updatedAt), asc(storyLedgerEntries.entityName));

      return rows.map(mapStoryLedgerEntryRow);
    },

    async findById(entryId: string) {
      const [row] = await db
        .select()
        .from(storyLedgerEntries)
        .where(eq(storyLedgerEntries.id, entryId))
        .limit(1);
      return row ? mapStoryLedgerEntryRow(row) : null;
    },

    async upsert(input: UpsertStoryLedgerEntryRecordInput): Promise<StoryLedgerEntryRecord> {
      const updatedAt = new Date();
      const [row] = await db
        .insert(storyLedgerEntries)
        .values({
          bookId: input.bookId,
          entryType: input.entryType,
          entityName: input.entityName,
          status: input.status,
          summary: input.summary,
          evidence: input.evidence,
          lastChapterId: input.lastChapterId,
          lastChapterTitle: input.lastChapterTitle,
          source: input.source,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [
            storyLedgerEntries.bookId,
            storyLedgerEntries.entryType,
            storyLedgerEntries.entityName,
          ],
          set: {
            status: input.status,
            summary: input.summary,
            evidence: input.evidence,
            lastChapterId: input.lastChapterId,
            lastChapterTitle: input.lastChapterTitle,
            source: input.source,
            updatedAt,
          },
        })
        .returning();

      if (!row) {
        throw new Error('账本条目保存失败：数据库未返回记录。');
      }
      return mapStoryLedgerEntryRow(row);
    },

    async update(entryId: string, patch: UpdateStoryLedgerEntryRecordPatch) {
      const values: Record<string, unknown> = { updatedAt: new Date() };
      if (patch.status !== undefined) values.status = patch.status;
      if (patch.summary !== undefined) values.summary = patch.summary;
      if (patch.evidence !== undefined) values.evidence = patch.evidence;
      if (patch.lastChapterId !== undefined) values.lastChapterId = patch.lastChapterId;
      if (patch.lastChapterTitle !== undefined) {
        values.lastChapterTitle = patch.lastChapterTitle;
      }

      const [row] = await db
        .update(storyLedgerEntries)
        .set(values)
        .where(eq(storyLedgerEntries.id, entryId))
        .returning();
      return row ? mapStoryLedgerEntryRow(row) : null;
    },

    async delete(entryId: string) {
      const rows = await db
        .delete(storyLedgerEntries)
        .where(eq(storyLedgerEntries.id, entryId))
        .returning({ id: storyLedgerEntries.id });
      return rows.length > 0;
    },
  };
}
