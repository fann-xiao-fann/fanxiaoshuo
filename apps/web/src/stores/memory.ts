import {
  isActiveStoryLedgerStatus,
  type BookMemoryStatusResponse,
  type CreateStoryLedgerEntryInputPayload,
  type ReconcileChapterLedgerInputPayload,
  type ReconcileChapterLedgerResponse,
  type ReindexBookMemoryInputPayload,
  type ReindexBookMemoryResponse,
  type SemanticMemorySearchResponse,
  type StoryLedgerEntryDto,
  type StoryLedgerEntryType,
  type StoryLedgerStatus,
  type UpdateStoryLedgerEntryInputPayload,
} from '@fanxiaoshuo/shared';
import { defineStore } from 'pinia';
import {
  describeError,
  isApiClientError,
  type FrontendErrorCode,
} from '@/api/errors';
import {
  createLedgerEntry,
  deleteLedgerEntry,
  getMemoryStatus,
  listLedger,
  reconcileChapterLedger,
  reindexMemory,
  searchMemory,
  updateLedgerEntry,
} from '@/api/memory';

/**
 * 写作工作区「账本与记忆」面板的状态容器（Change 8）。
 *
 * 职责：
 * - 维护当前作品的向量索引覆盖率（`status`）、账本条目（`ledgerEntries`）与最近一次语义检索结果；
 * - 收敛筛选态（类型 / 状态 / 关键字）与各动作的**独立** loading / error，
 *   让「重建索引」「AI 校准」「语义检索」互不阻塞；
 * - 所有网络调用都经 `@/api/memory` 的强类型客户端，响应 100% 由共享 Zod 契约解析。
 */
interface MemoryState {
  bookId: string | null;

  status: BookMemoryStatusResponse | null;
  ledgerEntries: StoryLedgerEntryDto[];
  searchResult: SemanticMemorySearchResponse | null;
  lastReindex: ReindexBookMemoryResponse | null;
  lastReconcile: ReconcileChapterLedgerResponse | null;

  /* 筛选态（面板上的类型片段 / 状态下拉 / 关键字输入） */
  entryTypeFilter: StoryLedgerEntryType | null;
  statusFilter: StoryLedgerStatus | null;
  keyword: string;

  /* 各动作独立 loading */
  loading: boolean;
  reindexing: boolean;
  reconciling: boolean;
  searching: boolean;
  savingEntry: boolean;
  deletingEntryId: string | null;

  /* 分区错误（互不覆盖，便于并排提示） */
  statusError: string | null;
  ledgerError: string | null;
  searchError: string | null;
  reindexError: string | null;
  reconcileError: string | null;
  entryError: string | null;
  /** AI 校准失败时的错误码（用于引导去 `/models` 绑定记忆管家角色） */
  reconcileErrorCode: FrontendErrorCode | null;
}

/** 本地 upsert：按 id 命中替换，否则按 `(entryType, entityName)` 幂等合并。 */
function upsertEntry(
  entries: StoryLedgerEntryDto[],
  next: StoryLedgerEntryDto,
): StoryLedgerEntryDto[] {
  const byIdIndex = entries.findIndex((item) => item.id === next.id);
  if (byIdIndex >= 0) {
    const copy = [...entries];
    copy[byIdIndex] = next;
    return copy;
  }
  const byEntityIndex = entries.findIndex(
    (item) => item.entryType === next.entryType && item.entityName === next.entityName,
  );
  if (byEntityIndex >= 0) {
    const copy = [...entries];
    copy[byEntityIndex] = next;
    return copy;
  }
  return [next, ...entries];
}

function matchesKeyword(entry: StoryLedgerEntryDto, keyword: string): boolean {
  if (keyword.length === 0) {
    return true;
  }
  return (
    entry.entityName.toLowerCase().includes(keyword) ||
    entry.summary.toLowerCase().includes(keyword) ||
    entry.evidence.toLowerCase().includes(keyword)
  );
}

export const useMemoryStore = defineStore('fx-memory', {
  state: (): MemoryState => ({
    bookId: null,

    status: null,
    ledgerEntries: [],
    searchResult: null,
    lastReindex: null,
    lastReconcile: null,

    entryTypeFilter: null,
    statusFilter: null,
    keyword: '',

    loading: false,
    reindexing: false,
    reconciling: false,
    searching: false,
    savingEntry: false,
    deletingEntryId: null,

    statusError: null,
    ledgerError: null,
    searchError: null,
    reindexError: null,
    reconcileError: null,
    entryError: null,
    reconcileErrorCode: null,
  }),

  getters: {
    /** 客户端筛选（服务端已支持同口径查询，这里保证切换筛选即时生效）。 */
    visibleLedgerEntries(state): StoryLedgerEntryDto[] {
      const keyword = state.keyword.trim().toLowerCase();
      return state.ledgerEntries.filter((entry) => {
        if (state.entryTypeFilter !== null && entry.entryType !== state.entryTypeFilter) {
          return false;
        }
        if (state.statusFilter !== null && entry.status !== state.statusFilter) {
          return false;
        }
        return matchesKeyword(entry, keyword);
      });
    },

    /** 各类型条目计数（筛选片段上的角标）。 */
    entryTypeCounts(state): Record<StoryLedgerEntryType, number> {
      const counts: Record<StoryLedgerEntryType, number> = {
        character_state: 0,
        foreshadowing: 0,
        world_event: 0,
      };
      for (const entry of state.ledgerEntries) {
        counts[entry.entryType] += 1;
      }
      return counts;
    },

    /** 仍需关注的条目数（活跃 / 已埋设 / 推进中）。 */
    activeLedgerCount(state): number {
      return state.ledgerEntries.filter((entry) => isActiveStoryLedgerStatus(entry.status)).length;
    },

    ledgerTotal(state): number {
      return state.ledgerEntries.length;
    },

    /** 设定卡向量覆盖率（0–100 整数，分母为 0 时为 0）。 */
    cardCoveragePercent(state): number {
      const total = state.status?.totalCards ?? 0;
      if (total <= 0) {
        return 0;
      }
      return Math.min(100, Math.round(((state.status?.embeddedCards ?? 0) / total) * 100));
    },

    /** 章节摘要向量覆盖率（0–100 整数，分母为 0 时为 0）。 */
    summaryCoveragePercent(state): number {
      const total = state.status?.totalSummaries ?? 0;
      if (total <= 0) {
        return 0;
      }
      return Math.min(100, Math.round(((state.status?.embeddedSummaries ?? 0) / total) * 100));
    },

    /** 是否配置了可用于语义召回的向量模型。 */
    embeddingReady(state): boolean {
      return state.status?.embeddingModelConfigured === true;
    },
  },

  actions: {
    /** 进入某本作品时并行加载状态与账本；单个失败不阻断另一区块。 */
    async loadAll(bookId: string): Promise<void> {
      if (this.bookId !== bookId) {
        this.bookId = bookId;
        this.status = null;
        this.ledgerEntries = [];
        this.searchResult = null;
        this.lastReindex = null;
        this.lastReconcile = null;
      }
      this.loading = true;
      try {
        await Promise.allSettled([this.loadStatus(bookId), this.loadLedger(bookId)]);
      } finally {
        this.loading = false;
      }
    },

    async loadStatus(bookId: string): Promise<void> {
      this.statusError = null;
      try {
        this.status = await getMemoryStatus(bookId);
      } catch (error) {
        this.status = null;
        this.statusError = describeError(error);
      }
    },

    /** 账本列表：把当前筛选态透传给服务端（服务端做大小写不敏感模糊匹配）。 */
    async loadLedger(bookId: string): Promise<void> {
      this.ledgerError = null;
      const keyword = this.keyword.trim();
      try {
        const response = await listLedger(bookId, {
          entryType: this.entryTypeFilter ?? undefined,
          status: this.statusFilter ?? undefined,
          q: keyword.length > 0 ? keyword : undefined,
        });
        this.ledgerEntries = response.items;
      } catch (error) {
        this.ledgerEntries = [];
        this.ledgerError = describeError(error);
      }
    },

    /** 重建全书向量索引；成功后刷新覆盖率状态。 */
    async reindex(
      bookId: string,
      payload: ReindexBookMemoryInputPayload = {},
    ): Promise<ReindexBookMemoryResponse | null> {
      this.reindexing = true;
      this.reindexError = null;
      try {
        const result = await reindexMemory(bookId, payload);
        this.lastReindex = result;
        await this.loadStatus(bookId);
        return result;
      } catch (error) {
        this.reindexError = describeError(error);
        return null;
      } finally {
        this.reindexing = false;
      }
    },

    /** 语义检索测试：保留最近一次结果，无向量模型时服务端自动降级关键词召回。 */
    async search(
      bookId: string,
      query: string,
      limit = 8,
    ): Promise<SemanticMemorySearchResponse | null> {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        this.searchError = '请输入用于语义检索的查询文本';
        return null;
      }
      this.searching = true;
      this.searchError = null;
      try {
        const result = await searchMemory(bookId, { query: trimmed, limit });
        this.searchResult = result;
        return result;
      } catch (error) {
        this.searchResult = null;
        this.searchError = describeError(error);
        return null;
      } finally {
        this.searching = false;
      }
    },

    /** 新增账本条目（服务端按 `(entryType, entityName)` 幂等 upsert）。 */
    async saveEntry(
      bookId: string,
      payload: CreateStoryLedgerEntryInputPayload,
    ): Promise<StoryLedgerEntryDto | null> {
      this.savingEntry = true;
      this.entryError = null;
      try {
        const entry = await createLedgerEntry(bookId, payload);
        this.ledgerEntries = upsertEntry(this.ledgerEntries, entry);
        void this.loadStatus(bookId);
        return entry;
      } catch (error) {
        this.entryError = describeError(error);
        return null;
      } finally {
        this.savingEntry = false;
      }
    },

    /** 行内编辑账本条目（状态 / 摘要 / 证据）。 */
    async updateEntry(
      bookId: string,
      entryId: string,
      patch: UpdateStoryLedgerEntryInputPayload,
    ): Promise<StoryLedgerEntryDto | null> {
      this.savingEntry = true;
      this.entryError = null;
      try {
        const entry = await updateLedgerEntry(bookId, entryId, patch);
        this.ledgerEntries = upsertEntry(this.ledgerEntries, entry);
        void this.loadStatus(bookId);
        return entry;
      } catch (error) {
        this.entryError = describeError(error);
        return null;
      } finally {
        this.savingEntry = false;
      }
    },

    /** 删除账本条目。 */
    async deleteEntry(bookId: string, entryId: string): Promise<boolean> {
      this.deletingEntryId = entryId;
      this.entryError = null;
      try {
        await deleteLedgerEntry(bookId, entryId);
        this.ledgerEntries = this.ledgerEntries.filter((item) => item.id !== entryId);
        void this.loadStatus(bookId);
        return true;
      } catch (error) {
        this.entryError = describeError(error);
        return false;
      } finally {
        this.deletingEntryId = null;
      }
    },

    /** 从当前章正文 AI 校准账本（`lorekeeper` 角色 + 统一网关计量）。 */
    async reconcileChapter(
      bookId: string,
      chapterId: string,
      payload: ReconcileChapterLedgerInputPayload = {},
    ): Promise<ReconcileChapterLedgerResponse | null> {
      this.reconciling = true;
      this.reconcileError = null;
      this.reconcileErrorCode = null;
      try {
        const result = await reconcileChapterLedger(chapterId, payload);
        this.lastReconcile = result;
        for (const entry of result.entries) {
          this.ledgerEntries = upsertEntry(this.ledgerEntries, entry);
        }
        void this.loadStatus(bookId);
        return result;
      } catch (error) {
        this.reconcileError = describeError(error);
        if (isApiClientError(error)) {
          this.reconcileErrorCode = error.code;
        }
        return null;
      } finally {
        this.reconciling = false;
      }
    },

    /** 清空全部状态（切书 / 离开工作区时调用）。 */
    reset(): void {
      this.bookId = null;
      this.status = null;
      this.ledgerEntries = [];
      this.searchResult = null;
      this.lastReindex = null;
      this.lastReconcile = null;
      this.entryTypeFilter = null;
      this.statusFilter = null;
      this.keyword = '';
      this.loading = false;
      this.reindexing = false;
      this.reconciling = false;
      this.searching = false;
      this.savingEntry = false;
      this.deletingEntryId = null;
      this.statusError = null;
      this.ledgerError = null;
      this.searchError = null;
      this.reindexError = null;
      this.reconcileError = null;
      this.entryError = null;
      this.reconcileErrorCode = null;
    },
  },
});
