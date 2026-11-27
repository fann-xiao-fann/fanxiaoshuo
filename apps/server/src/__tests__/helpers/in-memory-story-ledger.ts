import { randomUUID } from 'node:crypto';
import type {
  StoryLedgerEntryRecord,
  StoryLedgerListFilter,
  StoryLedgerRepository,
  UpdateStoryLedgerEntryRecordPatch,
  UpsertStoryLedgerEntryRecordInput,
} from '../../repositories/types.js';

/**
 * 人物状态 / 伏笔账本仓储的内存实现（测试专用，与 Drizzle 实现逐条语义对齐）：
 * - 列表按 `updatedAt DESC, entityName ASC` 排序；
 * - `q` 在实体名称 / 摘要 / 证据上做大小写不敏感模糊匹配；
 * - `upsert` 以 `(bookId, entryType, entityName)` 为冲突键幂等更新。
 */

export interface InMemoryStoryLedgerState {
  readonly entries: Map<string, StoryLedgerEntryRecord>;
}

export interface InMemoryStoryLedgerRepositories {
  readonly storyLedger: StoryLedgerRepository;
  readonly state: InMemoryStoryLedgerState;
}

function matchesKeyword(entry: StoryLedgerEntryRecord, keyword: string): boolean {
  if (keyword.length === 0) {
    return true;
  }
  return [entry.entityName, entry.summary, entry.evidence]
    .join('\n')
    .toLowerCase()
    .includes(keyword);
}

function compareEntries(a: StoryLedgerEntryRecord, b: StoryLedgerEntryRecord): number {
  const updated = b.updatedAt.getTime() - a.updatedAt.getTime();
  if (updated !== 0) {
    return updated;
  }
  return a.entityName.localeCompare(b.entityName, 'zh-Hans-CN');
}

export function createInMemoryStoryLedgerRepository(options: {
  now: () => Date;
}): InMemoryStoryLedgerRepositories {
  const now = options.now;
  const entryMap = new Map<string, StoryLedgerEntryRecord>();

  const storyLedger: StoryLedgerRepository = {
    async listByBook(bookId: string, filter: StoryLedgerListFilter = {}) {
      const keyword = filter.q?.trim().toLowerCase() ?? '';
      return [...entryMap.values()]
        .filter((entry) => entry.bookId === bookId)
        .filter((entry) => filter.entryType === undefined || entry.entryType === filter.entryType)
        .filter((entry) => filter.status === undefined || entry.status === filter.status)
        .filter((entry) => matchesKeyword(entry, keyword))
        .sort(compareEntries);
    },

    async findById(entryId: string) {
      return entryMap.get(entryId) ?? null;
    },

    async upsert(input: UpsertStoryLedgerEntryRecordInput) {
      const existing = [...entryMap.values()].find(
        (entry) =>
          entry.bookId === input.bookId &&
          entry.entryType === input.entryType &&
          entry.entityName === input.entityName,
      );
      const at = now();
      if (existing) {
        const next: StoryLedgerEntryRecord = {
          ...existing,
          status: input.status,
          summary: input.summary,
          evidence: input.evidence,
          lastChapterId: input.lastChapterId,
          lastChapterTitle: input.lastChapterTitle,
          source: input.source,
          updatedAt: at,
        };
        entryMap.set(next.id, next);
        return next;
      }

      const record: StoryLedgerEntryRecord = {
        id: randomUUID(),
        bookId: input.bookId,
        entryType: input.entryType,
        entityName: input.entityName,
        status: input.status,
        summary: input.summary,
        evidence: input.evidence,
        lastChapterId: input.lastChapterId,
        lastChapterTitle: input.lastChapterTitle,
        source: input.source,
        createdAt: at,
        updatedAt: at,
      };
      entryMap.set(record.id, record);
      return record;
    },

    async update(entryId: string, patch: UpdateStoryLedgerEntryRecordPatch) {
      const current = entryMap.get(entryId);
      if (!current) {
        return null;
      }
      const next: StoryLedgerEntryRecord = { ...current, ...patch, updatedAt: now() };
      entryMap.set(entryId, next);
      return next;
    },

    async delete(entryId: string) {
      return entryMap.delete(entryId);
    },
  };

  return { storyLedger, state: { entries: entryMap } };
}
