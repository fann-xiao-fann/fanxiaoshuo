import { and, count, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { countNovelWords } from '@fanxiaoshuo/shared';
import type { Database } from '../../db/client.js';
import {
  bookReferenceBindings,
  referenceBlueprints,
  referenceBooks,
  referenceChapters,
} from '../../db/schema.js';
import {
  mapReferenceBlueprintRow,
  mapReferenceBookRow,
  mapReferenceChapterMetaRow,
  mapReferenceChapterRow,
} from '../../mapping/rows.js';
import type {
  BookReferenceBindingRecord,
  CreateCatalogReferenceBookRecordInput,
  CreateReferenceBlueprintRecordInput,
  CreateReferenceBookRecordInput,
  ReferenceBlueprintListFilter,
  ReferenceBlueprintPage,
  ReferenceBlueprintRecord,
  ReferenceBookListFilter,
  ReferenceBookPage,
  ReferenceBookRecord,
  ReferenceChapterMetaRecord,
  ReferenceChapterRecord,
  ReferenceLibraryRepository,
  UpdateReferenceBlueprintRecordPatch,
} from '../types.js';

/**
 * Drizzle 实现的参考书库仓储（`reference_books` / `reference_chapters` /
 * `reference_blueprints` / `book_reference_bindings`）。
 *
 * 语义约定（与内存测试实现逐条对齐）：
 * - 写参考书与样章在**单事务**内完成，`chapter_count` / `total_word_count` 由服务端重算；
 * - 删除参考书依赖 `ON DELETE CASCADE` 清理样章，蓝图 `reference_book_id` 由
 *   `ON DELETE SET NULL` 置空（蓝图继续存活）；
 * - 创建蓝图时同步置 `has_blueprint = true`，删除蓝图时按剩余数量重算；
 * - 列表按 `updatedAt DESC, id DESC` 分页，筛选条件全部在 SQL 侧生效。
 */

/** `numeric(12,6)` 统一以 6 位小数字符串写入，避免 JS 浮点写出超长尾数。 */
function toNumericValue(value: number): string {
  return value.toFixed(6);
}

/** 关键字模糊匹配模式（`%` / `_` / `\` 转义，避免用户输入被当作通配符）。 */
function toLikePattern(keyword: string): string {
  const escaped = keyword.replace(/([\\%_])/g, '\\$1');
  return `%${escaped}%`;
}

export function createDrizzleReferenceLibraryRepository(db: Database): ReferenceLibraryRepository {
  return {
    async createBook(input: CreateReferenceBookRecordInput): Promise<ReferenceBookRecord> {
      const chapterRows = input.chapters.map((chapter, index) => ({
        chapterIndex: index,
        title: chapter.title,
        contentText: chapter.contentText,
        wordCount: countNovelWords(chapter.contentText),
      }));
      const totalWordCount = chapterRows.reduce((sum, chapter) => sum + chapter.wordCount, 0);

      return db.transaction(async (tx) => {
        const [bookRow] = await tx
          .insert(referenceBooks)
          .values({
            title: input.title,
            author: input.author,
            platform: input.platform,
            genre: input.genre,
            tagsJson: [...input.tags],
            synopsis: input.synopsis,
            sourceType: input.sourceType,
            metricsJson: { ...input.metrics },
            chapterCount: chapterRows.length,
            totalWordCount,
            hasBlueprint: false,
          })
          .returning();

        if (!bookRow) {
          throw new Error('参考书创建失败：数据库未返回记录。');
        }

        if (chapterRows.length > 0) {
          await tx.insert(referenceChapters).values(
            chapterRows.map((chapter) => ({
              referenceBookId: bookRow.id,
              ...chapter,
            })),
          );
        }

        return mapReferenceBookRow(bookRow);
      });
    },

    async createCatalogBooks(
      items: readonly CreateCatalogReferenceBookRecordInput[],
    ): Promise<ReferenceBookRecord[]> {
      if (items.length === 0) {
        return [];
      }
      const rows = await db
        .insert(referenceBooks)
        .values(
          items.map((item) => ({
            title: item.title,
            author: item.author,
            platform: item.platform,
            genre: item.genre,
            tagsJson: [...item.tags],
            synopsis: item.synopsis,
            sourceType: 'catalog_csv' as const,
            metricsJson: { ...item.metrics },
            chapterCount: 0,
            totalWordCount: 0,
            hasBlueprint: false,
          })),
        )
        .returning();
      return rows.map(mapReferenceBookRow);
    },

    async listBooks(filter: ReferenceBookListFilter): Promise<ReferenceBookPage> {
      const conditions: SQL[] = [
        ...(filter.platform === undefined
          ? []
          : [eq(referenceBooks.platform, filter.platform)]),
        ...(filter.genre === undefined || filter.genre.length === 0
          ? []
          : [ilike(referenceBooks.genre, toLikePattern(filter.genre))]),
        ...(filter.hasBlueprint === undefined
          ? []
          : [eq(referenceBooks.hasBlueprint, filter.hasBlueprint)]),
      ];

      if (filter.q !== undefined && filter.q.length > 0) {
        const pattern = toLikePattern(filter.q);
        const keywordCondition = or(
          ilike(referenceBooks.title, pattern),
          ilike(referenceBooks.author, pattern),
          ilike(referenceBooks.genre, pattern),
          ilike(referenceBooks.synopsis, pattern),
          sql`coalesce(${referenceBooks.tagsJson}::text, '') ilike ${pattern}`,
        );
        if (keywordCondition) {
          conditions.push(keywordCondition);
        }
      }

      const where = conditions.length === 0 ? undefined : and(...conditions);
      const [totalRow] = await db.select({ value: count() }).from(referenceBooks).where(where);
      const rows = await db
        .select()
        .from(referenceBooks)
        .where(where)
        .orderBy(desc(referenceBooks.updatedAt), desc(referenceBooks.id))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize);

      return {
        items: rows.map(mapReferenceBookRow),
        total: Number(totalRow?.value ?? 0),
      };
    },

    async findBookById(id: string): Promise<ReferenceBookRecord | null> {
      const [row] = await db
        .select()
        .from(referenceBooks)
        .where(eq(referenceBooks.id, id))
        .limit(1);
      return row ? mapReferenceBookRow(row) : null;
    },

    async listChapters(referenceBookId: string): Promise<ReferenceChapterMetaRecord[]> {
      const rows = await db
        .select({
          id: referenceChapters.id,
          referenceBookId: referenceChapters.referenceBookId,
          chapterIndex: referenceChapters.chapterIndex,
          title: referenceChapters.title,
          wordCount: referenceChapters.wordCount,
          createdAt: referenceChapters.createdAt,
        })
        .from(referenceChapters)
        .where(eq(referenceChapters.referenceBookId, referenceBookId))
        .orderBy(referenceChapters.chapterIndex);
      return rows.map(mapReferenceChapterMetaRow);
    },

    async findChapter(
      referenceBookId: string,
      chapterId: string,
    ): Promise<ReferenceChapterRecord | null> {
      const [row] = await db
        .select()
        .from(referenceChapters)
        .where(
          and(
            eq(referenceChapters.id, chapterId),
            eq(referenceChapters.referenceBookId, referenceBookId),
          ),
        )
        .limit(1);
      return row ? mapReferenceChapterRow(row) : null;
    },

    async deleteBook(id: string): Promise<boolean> {
      const rows = await db
        .delete(referenceBooks)
        .where(eq(referenceBooks.id, id))
        .returning({ id: referenceBooks.id });
      return rows.length > 0;
    },

    async createBlueprint(
      input: CreateReferenceBlueprintRecordInput,
    ): Promise<ReferenceBlueprintRecord> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(referenceBlueprints)
          .values({
            referenceBookId: input.referenceBookId,
            title: input.title,
            platformFlavor: input.platformFlavor,
            genre: input.genre,
            summary: input.summary,
            blueprintJson: input.blueprint,
            analyzedChapters: input.analyzedChapters,
            modelRef: input.modelRef,
            inputTokens: input.inputTokens,
            outputTokens: input.outputTokens,
            estimatedCostUsd: toNumericValue(input.estimatedCostUsd),
          })
          .returning();

        if (!row) {
          throw new Error('拆书蓝图写入失败：数据库未返回记录。');
        }

        if (input.referenceBookId !== null) {
          await tx
            .update(referenceBooks)
            .set({ hasBlueprint: true, updatedAt: new Date() })
            .where(eq(referenceBooks.id, input.referenceBookId));
        }

        return mapReferenceBlueprintRow(row);
      });
    },

    async listBlueprints(filter: ReferenceBlueprintListFilter): Promise<ReferenceBlueprintPage> {
      const conditions: SQL[] = [
        ...(filter.platformFlavor === undefined
          ? []
          : [eq(referenceBlueprints.platformFlavor, filter.platformFlavor)]),
        ...(filter.referenceBookId === undefined
          ? []
          : [eq(referenceBlueprints.referenceBookId, filter.referenceBookId)]),
      ];

      if (filter.q !== undefined && filter.q.length > 0) {
        const pattern = toLikePattern(filter.q);
        const keywordCondition = or(
          ilike(referenceBlueprints.title, pattern),
          ilike(referenceBlueprints.summary, pattern),
          ilike(referenceBlueprints.genre, pattern),
        );
        if (keywordCondition) {
          conditions.push(keywordCondition);
        }
      }

      const where = conditions.length === 0 ? undefined : and(...conditions);
      const [totalRow] = await db
        .select({ value: count() })
        .from(referenceBlueprints)
        .where(where);
      const rows = await db
        .select()
        .from(referenceBlueprints)
        .where(where)
        .orderBy(desc(referenceBlueprints.updatedAt), desc(referenceBlueprints.id))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize);

      return {
        items: rows.map(mapReferenceBlueprintRow),
        total: Number(totalRow?.value ?? 0),
      };
    },

    async listBlueprintsByBook(referenceBookId: string): Promise<ReferenceBlueprintRecord[]> {
      const rows = await db
        .select()
        .from(referenceBlueprints)
        .where(eq(referenceBlueprints.referenceBookId, referenceBookId))
        .orderBy(desc(referenceBlueprints.updatedAt), desc(referenceBlueprints.id));
      return rows.map(mapReferenceBlueprintRow);
    },

    async findBlueprintById(id: string): Promise<ReferenceBlueprintRecord | null> {
      const [row] = await db
        .select()
        .from(referenceBlueprints)
        .where(eq(referenceBlueprints.id, id))
        .limit(1);
      return row ? mapReferenceBlueprintRow(row) : null;
    },

    async updateBlueprint(
      id: string,
      patch: UpdateReferenceBlueprintRecordPatch,
    ): Promise<ReferenceBlueprintRecord | null> {
      const [row] = await db
        .update(referenceBlueprints)
        .set({
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.platformFlavor === undefined ? {} : { platformFlavor: patch.platformFlavor }),
          ...(patch.genre === undefined ? {} : { genre: patch.genre }),
          ...(patch.summary === undefined ? {} : { summary: patch.summary }),
          ...(patch.blueprint === undefined ? {} : { blueprintJson: patch.blueprint }),
          updatedAt: new Date(),
        })
        .where(eq(referenceBlueprints.id, id))
        .returning();
      return row ? mapReferenceBlueprintRow(row) : null;
    },

    async deleteBlueprint(id: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(referenceBlueprints)
          .where(eq(referenceBlueprints.id, id))
          .returning({ referenceBookId: referenceBlueprints.referenceBookId });

        if (!deleted) {
          return false;
        }

        if (deleted.referenceBookId !== null) {
          const [remaining] = await tx
            .select({ value: count() })
            .from(referenceBlueprints)
            .where(eq(referenceBlueprints.referenceBookId, deleted.referenceBookId));
          await tx
            .update(referenceBooks)
            .set({ hasBlueprint: Number(remaining?.value ?? 0) > 0, updatedAt: new Date() })
            .where(eq(referenceBooks.id, deleted.referenceBookId));
        }

        return true;
      });
    },

    async findBoundBlueprintByBookId(bookId: string): Promise<ReferenceBlueprintRecord | null> {
      const [row] = await db
        .select({ blueprint: referenceBlueprints })
        .from(bookReferenceBindings)
        .innerJoin(
          referenceBlueprints,
          eq(referenceBlueprints.id, bookReferenceBindings.blueprintId),
        )
        .where(eq(bookReferenceBindings.bookId, bookId))
        .limit(1);
      return row ? mapReferenceBlueprintRow(row.blueprint) : null;
    },

    async findBinding(bookId: string): Promise<BookReferenceBindingRecord | null> {
      const [row] = await db
        .select()
        .from(bookReferenceBindings)
        .where(eq(bookReferenceBindings.bookId, bookId))
        .limit(1);
      if (!row) {
        return null;
      }
      return {
        bookId: row.bookId,
        blueprintId: row.blueprintId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },

    async upsertBinding(bookId: string, blueprintId: string): Promise<BookReferenceBindingRecord> {
      const updatedAt = new Date();
      const [row] = await db
        .insert(bookReferenceBindings)
        .values({ bookId, blueprintId, updatedAt })
        .onConflictDoUpdate({
          target: bookReferenceBindings.bookId,
          set: { blueprintId, updatedAt },
        })
        .returning();

      if (!row) {
        throw new Error('作品蓝图绑定写入失败：数据库未返回记录。');
      }
      return {
        bookId: row.bookId,
        blueprintId: row.blueprintId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },

    async deleteBinding(bookId: string): Promise<boolean> {
      const rows = await db
        .delete(bookReferenceBindings)
        .where(eq(bookReferenceBindings.bookId, bookId))
        .returning({ bookId: bookReferenceBindings.bookId });
      return rows.length > 0;
    },
  };
}
