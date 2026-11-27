import type {
  BookMemoryStatusResponse,
  ReconcileChapterLedgerResponse,
  ReindexBookMemoryResponse,
  SemanticMemorySearchResponse,
  StoryLedgerEntryDto,
} from '@fanxiaoshuo/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/memory', () => ({
  getMemoryStatus: vi.fn(),
  reindexMemory: vi.fn(),
  searchMemory: vi.fn(),
  listLedger: vi.fn(),
  createLedgerEntry: vi.fn(),
  updateLedgerEntry: vi.fn(),
  deleteLedgerEntry: vi.fn(),
  reconcileChapterLedger: vi.fn(),
}));

import { ApiClientError } from '@/api/errors';
import * as memoryApi from '@/api/memory';
import { useMemoryStore } from '@/stores/memory';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_BOOK_ID = '11111111-2222-4222-8222-222222222222';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const ENTRY_ID = '33333333-3333-4333-8333-333333333333';
const ENTRY_ID_2 = '33333333-3333-4333-8333-333333333334';
const NOW = '2024-05-01T10:00:00.000Z';
const LATER = '2024-05-01T10:05:00.000Z';

const getStatusMock = vi.mocked(memoryApi.getMemoryStatus);
const reindexMock = vi.mocked(memoryApi.reindexMemory);
const searchMock = vi.mocked(memoryApi.searchMemory);
const listLedgerMock = vi.mocked(memoryApi.listLedger);
const createEntryMock = vi.mocked(memoryApi.createLedgerEntry);
const updateEntryMock = vi.mocked(memoryApi.updateLedgerEntry);
const deleteEntryMock = vi.mocked(memoryApi.deleteLedgerEntry);
const reconcileMock = vi.mocked(memoryApi.reconcileChapterLedger);

function makeStatus(overrides: Partial<BookMemoryStatusResponse> = {}): BookMemoryStatusResponse {
  return {
    bookId: BOOK_ID,
    totalCards: 8,
    embeddedCards: 6,
    totalSummaries: 4,
    embeddedSummaries: 2,
    totalLedgerEntries: 3,
    activeLedgerEntries: 2,
    embeddingModelConfigured: true,
    embeddingModelRef: 'openai/text-embedding-3-small',
    ...overrides,
  };
}

function makeEntry(overrides: Partial<StoryLedgerEntryDto> = {}): StoryLedgerEntryDto {
  return {
    id: ENTRY_ID,
    bookId: BOOK_ID,
    entryType: 'character_state',
    entityName: '沈照夜',
    status: 'active',
    summary: '左臂受伤仍强撑',
    evidence: '他压住伤口继续前行',
    lastChapterId: CHAPTER_ID,
    lastChapterTitle: '第1章 夜行',
    source: 'manual',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeReindex(overrides: Partial<ReindexBookMemoryResponse> = {}): ReindexBookMemoryResponse {
  return {
    bookId: BOOK_ID,
    indexedCards: 2,
    indexedSummaries: 2,
    skippedCards: 6,
    skippedSummaries: 2,
    modelRef: 'openai/text-embedding-3-small',
    dimensions: 1536,
    inputTokens: 1200,
    estimatedCostUsd: 0.0001,
    latencyMs: 880,
    usageLogId: null,
    ...overrides,
  };
}

function makeSearch(
  overrides: Partial<SemanticMemorySearchResponse> = {},
): SemanticMemorySearchResponse {
  return {
    query: '灯塔下的第二艘船',
    usedSemanticSearch: true,
    embeddingModelRef: 'openai/text-embedding-3-small',
    hits: [
      {
        kind: 'summary',
        id: CHAPTER_ID,
        title: '第1章 夜行',
        snippet: '灯塔熄灭前一瞬，海面浮起第二艘船',
        categoryOrType: '',
        score: 0.91,
        semanticScore: 0.86,
        matchedBy: 'hybrid',
      },
    ],
    ...overrides,
  };
}

function makeReconcile(
  overrides: Partial<ReconcileChapterLedgerResponse> = {},
): ReconcileChapterLedgerResponse {
  return {
    upsertedCount: 2,
    entries: [
      makeEntry({ status: 'progressed', updatedAt: LATER }),
      makeEntry({
        id: ENTRY_ID_2,
        entryType: 'foreshadowing',
        entityName: '锈蚀铜牌',
        status: 'planted',
        summary: '铜牌上的陌生徽记',
        source: 'ai',
        updatedAt: LATER,
      }),
    ],
    usage: { inputTokens: 1800, outputTokens: 320, estimatedCostUsd: 0.002, latencyMs: 1500 },
    modelRef: 'deepseek/deepseek-chat',
    usageLogId: null,
    ...overrides,
  };
}

let store: ReturnType<typeof useMemoryStore>;

beforeEach(() => {
  setActivePinia(createPinia());
  store = useMemoryStore();
  getStatusMock.mockResolvedValue(makeStatus());
  listLedgerMock.mockResolvedValue({ items: [makeEntry()], total: 1 });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useMemoryStore · 加载与筛选', () => {
  it('loadAll 并行加载索引状态与账本并记录 loading', async () => {
    await store.loadAll(BOOK_ID);

    expect(getStatusMock).toHaveBeenCalledWith(BOOK_ID);
    expect(listLedgerMock).toHaveBeenCalledWith(BOOK_ID, {
      entryType: undefined,
      status: undefined,
      q: undefined,
    });
    expect(store.bookId).toBe(BOOK_ID);
    expect(store.status?.embeddedCards).toBe(6);
    expect(store.ledgerEntries).toHaveLength(1);
    expect(store.loading).toBe(false);
    expect(store.statusError).toBeNull();
    expect(store.ledgerError).toBeNull();
  });

  it('切换作品时清空上一本的残留状态', async () => {
    await store.loadAll(BOOK_ID);
    store.keyword = '铜牌';

    listLedgerMock.mockResolvedValue({ items: [], total: 0 });
    await store.loadAll(OTHER_BOOK_ID);

    expect(store.bookId).toBe(OTHER_BOOK_ID);
    expect(store.ledgerEntries).toHaveLength(0);
    expect(store.searchResult).toBeNull();
    // 筛选态跨书保留，但会随查询透传给服务端
    expect(listLedgerMock).toHaveBeenLastCalledWith(OTHER_BOOK_ID, {
      entryType: undefined,
      status: undefined,
      q: '铜牌',
    });
  });

  it('单个请求失败只收敛到对应分区错误', async () => {
    getStatusMock.mockRejectedValue(
      new ApiClientError('后端未启动', { code: 'NETWORK_ERROR', status: 0 }),
    );

    await store.loadAll(BOOK_ID);

    expect(store.status).toBeNull();
    expect(store.statusError).toBe('后端未启动');
    expect(store.ledgerError).toBeNull();
    expect(store.ledgerEntries).toHaveLength(1);
    expect(store.loading).toBe(false);
  });

  it('覆盖率与活跃条目计数按共享状态计算', async () => {
    listLedgerMock.mockResolvedValue({
      items: [
        makeEntry(),
        makeEntry({ id: ENTRY_ID_2, status: 'resolved', entryType: 'foreshadowing' }),
        makeEntry({
          id: '33333333-3333-4333-8333-333333333335',
          status: 'planted',
          entryType: 'world_event',
        }),
      ],
      total: 3,
    });

    await store.loadAll(BOOK_ID);

    expect(store.cardCoveragePercent).toBe(75);
    expect(store.summaryCoveragePercent).toBe(50);
    expect(store.ledgerTotal).toBe(3);
    expect(store.activeLedgerCount).toBe(2);
    expect(store.entryTypeCounts).toEqual({
      character_state: 1,
      foreshadowing: 1,
      world_event: 1,
    });
    expect(store.embeddingReady).toBe(true);
  });

  it('类型 / 状态 / 关键字筛选即时作用于可见条目', async () => {
    listLedgerMock.mockResolvedValue({
      items: [
        makeEntry(),
        makeEntry({
          id: ENTRY_ID_2,
          entryType: 'foreshadowing',
          entityName: '锈蚀铜牌',
          summary: '徽记指向南境',
          status: 'planted',
        }),
      ],
      total: 2,
    });
    await store.loadAll(BOOK_ID);

    store.entryTypeFilter = 'foreshadowing';
    expect(store.visibleLedgerEntries.map((entry) => entry.entityName)).toEqual(['锈蚀铜牌']);

    store.entryTypeFilter = null;
    store.statusFilter = 'active';
    expect(store.visibleLedgerEntries.map((entry) => entry.id)).toEqual([ENTRY_ID]);

    store.statusFilter = null;
    store.keyword = '南境';
    expect(store.visibleLedgerEntries.map((entry) => entry.id)).toEqual([ENTRY_ID_2]);

    store.keyword = '不存在的关键字';
    expect(store.visibleLedgerEntries).toHaveLength(0);
  });
});

describe('useMemoryStore · 索引重建与语义检索', () => {
  it('reindex 成功后刷新索引状态并保留最近一次结果', async () => {
    reindexMock.mockResolvedValue(makeReindex());
    await store.loadAll(BOOK_ID);
    getStatusMock.mockResolvedValue(makeStatus({ embeddedCards: 8, embeddedSummaries: 4 }));

    const result = await store.reindex(BOOK_ID, { force: true });

    expect(reindexMock).toHaveBeenCalledWith(BOOK_ID, { force: true });
    expect(result?.dimensions).toBe(1536);
    expect(store.lastReindex?.indexedCards).toBe(2);
    expect(store.status?.embeddedCards).toBe(8);
    expect(store.reindexing).toBe(false);
    expect(store.reindexError).toBeNull();
  });

  it('reindex 失败时收敛错误且不影响既有状态', async () => {
    reindexMock.mockRejectedValue(
      new ApiClientError('尚未配置语义向量模型', {
        code: 'EMBEDDING_MODEL_NOT_CONFIGURED',
        status: 409,
      }),
    );
    await store.loadAll(BOOK_ID);

    const result = await store.reindex(BOOK_ID);

    expect(result).toBeNull();
    expect(store.reindexError).toBe('尚未配置语义向量模型');
    expect(store.reindexing).toBe(false);
    expect(store.status?.embeddedCards).toBe(6);
  });

  it('search 写入命中结果，空查询直接返回 null', async () => {
    searchMock.mockResolvedValue(makeSearch());

    const empty = await store.search(BOOK_ID, '   ');
    expect(empty).toBeNull();
    expect(searchMock).not.toHaveBeenCalled();
    expect(store.searchError).toBe('请输入用于语义检索的查询文本');

    const result = await store.search(BOOK_ID, '灯塔下的第二艘船', 5);

    expect(searchMock).toHaveBeenCalledWith(BOOK_ID, { query: '灯塔下的第二艘船', limit: 5 });
    expect(result?.hits[0]?.matchedBy).toBe('hybrid');
    expect(store.searchResult?.usedSemanticSearch).toBe(true);
    expect(store.searching).toBe(false);
    expect(store.searchError).toBeNull();
  });

  it('search 失败时清空结果并记录错误', async () => {
    store.searchResult = makeSearch();
    searchMock.mockRejectedValue(
      new ApiClientError('检索服务不可用', { code: 'SERVICE_UNAVAILABLE', status: 503 }),
    );

    const result = await store.search(BOOK_ID, '灯河');

    expect(result).toBeNull();
    expect(store.searchResult).toBeNull();
    expect(store.searchError).toBe('检索服务不可用');
  });
});

describe('useMemoryStore · 账本 CRUD 与 AI 校准', () => {
  beforeEach(async () => {
    await store.loadAll(BOOK_ID);
  });

  it('saveEntry 按幂等键合并到本地列表并刷新状态', async () => {
    const created = makeEntry({
      id: ENTRY_ID_2,
      entityName: '锈蚀铜牌',
      entryType: 'foreshadowing',
      status: 'planted',
    });
    createEntryMock.mockResolvedValue(created);

    const result = await store.saveEntry(BOOK_ID, {
      entryType: 'foreshadowing',
      entityName: '锈蚀铜牌',
      status: 'planted',
      summary: '',
      evidence: '',
    });

    expect(createEntryMock).toHaveBeenCalledWith(BOOK_ID, {
      entryType: 'foreshadowing',
      entityName: '锈蚀铜牌',
      status: 'planted',
      summary: '',
      evidence: '',
    });
    expect(result?.id).toBe(ENTRY_ID_2);
    expect(store.ledgerEntries[0]?.id).toBe(ENTRY_ID_2);
    expect(store.savingEntry).toBe(false);
    expect(getStatusMock).toHaveBeenCalledTimes(2);
  });

  it('saveEntry 对同类型同名条目原地替换而非新增', async () => {
    createEntryMock.mockResolvedValue(makeEntry({ status: 'progressed', summary: '伤势恶化' }));

    await store.saveEntry(BOOK_ID, {
      entryType: 'character_state',
      entityName: '沈照夜',
      status: 'progressed',
    });

    expect(store.ledgerEntries).toHaveLength(1);
    expect(store.ledgerEntries[0]?.status).toBe('progressed');
  });

  it('updateEntry 更新本地条目并在失败时收敛错误', async () => {
    updateEntryMock.mockResolvedValue(makeEntry({ status: 'resolved', updatedAt: LATER }));

    const updated = await store.updateEntry(BOOK_ID, ENTRY_ID, { status: 'resolved' });

    expect(updateEntryMock).toHaveBeenCalledWith(BOOK_ID, ENTRY_ID, { status: 'resolved' });
    expect(updated?.status).toBe('resolved');
    expect(store.ledgerEntries[0]?.status).toBe('resolved');

    updateEntryMock.mockRejectedValue(
      new ApiClientError('账本条目不存在', { code: 'STORY_LEDGER_ENTRY_NOT_FOUND', status: 404 }),
    );
    const failed = await store.updateEntry(BOOK_ID, ENTRY_ID, { summary: 'x' });

    expect(failed).toBeNull();
    expect(store.entryError).toBe('账本条目不存在');
    expect(store.savingEntry).toBe(false);
  });

  it('deleteEntry 移除本地条目并维护 deletingEntryId', async () => {
    deleteEntryMock.mockResolvedValue(undefined);

    const ok = await store.deleteEntry(BOOK_ID, ENTRY_ID);

    expect(ok).toBe(true);
    expect(deleteEntryMock).toHaveBeenCalledWith(BOOK_ID, ENTRY_ID);
    expect(store.ledgerEntries).toHaveLength(0);
    expect(store.deletingEntryId).toBeNull();
  });

  it('deleteEntry 失败时保留条目并记录错误', async () => {
    deleteEntryMock.mockRejectedValue(
      new ApiClientError('账本条目不存在', { code: 'STORY_LEDGER_ENTRY_NOT_FOUND', status: 404 }),
    );

    const ok = await store.deleteEntry(BOOK_ID, ENTRY_ID);

    expect(ok).toBe(false);
    expect(store.ledgerEntries).toHaveLength(1);
    expect(store.entryError).toBe('账本条目不存在');
    expect(store.deletingEntryId).toBeNull();
  });

  it('reconcileChapter 幂等合并 AI 校准结果并记录用量', async () => {
    reconcileMock.mockResolvedValue(makeReconcile());

    const result = await store.reconcileChapter(BOOK_ID, CHAPTER_ID, { save: true });

    expect(reconcileMock).toHaveBeenCalledWith(CHAPTER_ID, { save: true });
    expect(result?.upsertedCount).toBe(2);
    expect(store.lastReconcile?.modelRef).toBe('deepseek/deepseek-chat');
    // 沈照夜被原地更新，锈蚀铜牌新增
    expect(store.ledgerEntries).toHaveLength(2);
    expect(store.ledgerEntries.find((entry) => entry.entryType === 'foreshadowing')?.source).toBe(
      'ai',
    );
    expect(store.reconciling).toBe(false);
    expect(store.reconcileError).toBeNull();
  });

  it('reconcileChapter 失败时保留错误码用于引导绑定角色模型', async () => {
    reconcileMock.mockRejectedValue(
      new ApiClientError('设定档案员尚未绑定模型', {
        code: 'AGENT_ROLE_UNBOUND',
        status: 409,
      }),
    );

    const result = await store.reconcileChapter(BOOK_ID, CHAPTER_ID);

    expect(result).toBeNull();
    expect(store.reconcileError).toBe('设定档案员尚未绑定模型');
    expect(store.reconcileErrorCode).toBe('AGENT_ROLE_UNBOUND');
    expect(store.reconciling).toBe(false);
  });
});

describe('useMemoryStore · reset', () => {
  it('reset 清空书籍、列表、筛选与全部 loading / error', async () => {
    await store.loadAll(BOOK_ID);
    store.entryTypeFilter = 'foreshadowing';
    store.statusFilter = 'planted';
    store.keyword = '铜牌';
    store.searchResult = makeSearch();
    store.searchError = '旧错误';

    store.reset();

    expect(store.bookId).toBeNull();
    expect(store.status).toBeNull();
    expect(store.ledgerEntries).toHaveLength(0);
    expect(store.searchResult).toBeNull();
    expect(store.entryTypeFilter).toBeNull();
    expect(store.statusFilter).toBeNull();
    expect(store.keyword).toBe('');
    expect(store.loading).toBe(false);
    expect(store.reindexing).toBe(false);
    expect(store.reconciling).toBe(false);
    expect(store.searching).toBe(false);
    expect(store.savingEntry).toBe(false);
    expect(store.deletingEntryId).toBeNull();
    expect(store.searchError).toBeNull();
    expect(store.reconcileErrorCode).toBeNull();
  });
});
