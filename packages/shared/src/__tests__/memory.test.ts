import { describe, expect, it } from 'vitest';
import {
  STORY_LEDGER_ENTRY_TYPES,
  STORY_LEDGER_ENTRY_TYPE_LABELS,
  STORY_LEDGER_SOURCES,
  STORY_LEDGER_STATUSES,
  STORY_LEDGER_STATUS_LABELS,
  bookMemoryStatusResponseSchema,
  createStoryLedgerEntrySchema,
  isActiveStoryLedgerStatus,
  reconcileChapterLedgerResponseSchema,
  reconcileChapterLedgerSchema,
  reindexBookMemoryResponseSchema,
  reindexBookMemorySchema,
  semanticMemoryHitKindSchema,
  semanticMemorySearchHitSchema,
  semanticMemorySearchResponseSchema,
  semanticMemorySearchSchema,
  storyLedgerEntryDtoSchema,
  storyLedgerEntryTypeSchema,
  storyLedgerListQuerySchema,
  storyLedgerListResponseSchema,
  storyLedgerSourceSchema,
  storyLedgerStatusSchema,
  updateStoryLedgerEntrySchema,
} from '../schemas/memory.js';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const CHAPTER_ID = '33333333-3333-4333-8333-333333333333';
const USAGE_LOG_ID = '44444444-4444-4444-8444-444444444444';
const TS = '2025-09-10T11:12:13.000Z';

/* -------------------------------------------------------------------------- */
/*                              账本枚举与标签                                 */
/* -------------------------------------------------------------------------- */

describe('账本条目枚举与中文展示名', () => {
  it('三种条目类型与五种状态字面量符合设计文档', () => {
    expect(STORY_LEDGER_ENTRY_TYPES).toEqual(['character_state', 'foreshadowing', 'world_event']);
    expect(STORY_LEDGER_STATUSES).toEqual([
      'active',
      'planted',
      'progressed',
      'resolved',
      'abandoned',
    ]);
    expect(STORY_LEDGER_SOURCES).toEqual(['manual', 'ai']);
  });

  it('类型 / 状态中文展示名与枚举 100% 键对齐', () => {
    expect(Object.keys(STORY_LEDGER_ENTRY_TYPE_LABELS)).toEqual([...STORY_LEDGER_ENTRY_TYPES]);
    expect(Object.keys(STORY_LEDGER_STATUS_LABELS)).toEqual([...STORY_LEDGER_STATUSES]);
    expect(STORY_LEDGER_ENTRY_TYPE_LABELS.character_state).toBe('人物状态');
    expect(STORY_LEDGER_ENTRY_TYPE_LABELS.foreshadowing).toBe('伏笔线索');
    expect(STORY_LEDGER_ENTRY_TYPE_LABELS.world_event).toBe('世界事件');
    expect(STORY_LEDGER_STATUS_LABELS.active).toBe('进行中');
    expect(STORY_LEDGER_STATUS_LABELS.planted).toBe('已埋设');
    expect(STORY_LEDGER_STATUS_LABELS.progressed).toBe('推进中');
    expect(STORY_LEDGER_STATUS_LABELS.resolved).toBe('已回收');
    expect(STORY_LEDGER_STATUS_LABELS.abandoned).toBe('已废弃');
    for (const label of [
      ...Object.values(STORY_LEDGER_ENTRY_TYPE_LABELS),
      ...Object.values(STORY_LEDGER_STATUS_LABELS),
    ]) {
      expect(/[\u4e00-\u9fa5]/.test(label)).toBe(true);
    }
  });

  it('enum schema 接受全部合法值并拒绝未知值', () => {
    for (const type of STORY_LEDGER_ENTRY_TYPES) {
      expect(storyLedgerEntryTypeSchema.safeParse(type).success).toBe(true);
    }
    for (const status of STORY_LEDGER_STATUSES) {
      expect(storyLedgerStatusSchema.safeParse(status).success).toBe(true);
    }
    for (const source of STORY_LEDGER_SOURCES) {
      expect(storyLedgerSourceSchema.safeParse(source).success).toBe(true);
    }
    expect(storyLedgerEntryTypeSchema.safeParse('relationship').success).toBe(false);
    expect(storyLedgerStatusSchema.safeParse('ACTIVE').success).toBe(false);
    expect(storyLedgerSourceSchema.safeParse('import').success).toBe(false);
  });

  it('isActiveStoryLedgerStatus 仅把 active / planted / progressed 视为活跃', () => {
    expect(isActiveStoryLedgerStatus('active')).toBe(true);
    expect(isActiveStoryLedgerStatus('planted')).toBe(true);
    expect(isActiveStoryLedgerStatus('progressed')).toBe(true);
    expect(isActiveStoryLedgerStatus('resolved')).toBe(false);
    expect(isActiveStoryLedgerStatus('abandoned')).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  账本 DTO                                   */
/* -------------------------------------------------------------------------- */

const entryFixture = {
  id: ENTRY_ID,
  bookId: BOOK_ID,
  entryType: 'foreshadowing',
  entityName: '金色丹纹',
  status: 'planted',
  summary: '炼废丹渣里出现极细金纹，疑似上古丹方遗留。',
  evidence: '丹渣底部那道金纹一闪而没。',
  lastChapterId: CHAPTER_ID,
  lastChapterTitle: '第1章 初入宗门',
  source: 'manual',
  createdAt: TS,
  updatedAt: TS,
};

describe('storyLedgerEntryDtoSchema', () => {
  it('接受完整账本条目 DTO', () => {
    const parsed = storyLedgerEntryDtoSchema.parse(entryFixture);
    expect(parsed.id).toBe(ENTRY_ID);
    expect(parsed.entryType).toBe('foreshadowing');
    expect(parsed.status).toBe('planted');
    expect(parsed.entityName).toBe('金色丹纹');
    expect(parsed.lastChapterId).toBe(CHAPTER_ID);
    expect(parsed.source).toBe('manual');
  });

  it('允许 lastChapterId 为 null（从未出场）', () => {
    const parsed = storyLedgerEntryDtoSchema.parse({
      ...entryFixture,
      lastChapterId: null,
      lastChapterTitle: '',
    });
    expect(parsed.lastChapterId).toBeNull();
    expect(parsed.lastChapterTitle).toBe('');
  });

  it('拒绝非法 UUID、非法枚举、越界长度与未知字段', () => {
    expect(storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, id: 'entry-1' }).success).toBe(
      false,
    );
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, entryType: 'relationship' }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, status: 'pending' }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, source: 'import' }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, entityName: '' }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, entityName: 'x'.repeat(121) }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, summary: 'x'.repeat(1001) }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, evidence: 'x'.repeat(601) }).success,
    ).toBe(false);
    expect(
      storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, lastChapterTitle: 'x'.repeat(121) })
        .success,
    ).toBe(false);
    expect(storyLedgerEntryDtoSchema.safeParse({ ...entryFixture, extra: 1 }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                              账本列表查询                                   */
/* -------------------------------------------------------------------------- */

describe('storyLedgerListQuerySchema / storyLedgerListResponseSchema', () => {
  it('空查询串降级为「未传」', () => {
    const parsed = storyLedgerListQuerySchema.parse({ entryType: '', status: '', q: '' });
    expect(parsed.entryType).toBeUndefined();
    expect(parsed.status).toBeUndefined();
    expect(parsed.q).toBeUndefined();
  });

  it('接受类型 / 状态 / 关键字筛选并裁剪关键字空白', () => {
    const parsed = storyLedgerListQuerySchema.parse({
      entryType: 'character_state',
      status: 'progressed',
      q: '  林惊羽  ',
    });
    expect(parsed.entryType).toBe('character_state');
    expect(parsed.status).toBe('progressed');
    expect(parsed.q).toBe('林惊羽');
  });

  it('拒绝非法筛选值与未知查询参数', () => {
    expect(storyLedgerListQuerySchema.safeParse({ entryType: 'relationship' }).success).toBe(false);
    expect(storyLedgerListQuerySchema.safeParse({ status: 'pending' }).success).toBe(false);
    expect(storyLedgerListQuerySchema.safeParse({ q: 'x'.repeat(121) }).success).toBe(false);
    expect(storyLedgerListQuerySchema.safeParse({ page: '1' }).success).toBe(false);
  });

  it('列表响应含条目数组与非负总数', () => {
    const parsed = storyLedgerListResponseSchema.parse({
      items: [entryFixture],
      total: 1,
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
    expect(storyLedgerListResponseSchema.safeParse({ items: [], total: -1 }).success).toBe(false);
    expect(storyLedgerListResponseSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                              账本 CRUD 请求                                 */
/* -------------------------------------------------------------------------- */

describe('createStoryLedgerEntrySchema', () => {
  it('仅提供类型与实体名即补齐默认值', () => {
    const parsed = createStoryLedgerEntrySchema.parse({
      entryType: 'character_state',
      entityName: '  林惊羽  ',
    });
    expect(parsed.entityName).toBe('林惊羽');
    expect(parsed.status).toBe('active');
    expect(parsed.summary).toBe('');
    expect(parsed.evidence).toBe('');
    expect(parsed.lastChapterId).toBeUndefined();
    expect(parsed.lastChapterTitle).toBeUndefined();
  });

  it('接受完整字段并允许 lastChapterId 显式为 null', () => {
    const parsed = createStoryLedgerEntrySchema.parse({
      entryType: 'world_event',
      entityName: '宗门大比',
      status: 'planted',
      summary: '三年一度的内门大比即将开启。',
      evidence: '晨钟三响，大比开炉。',
      lastChapterId: null,
      lastChapterTitle: '第2章 大比开炉',
    });
    expect(parsed.status).toBe('planted');
    expect(parsed.lastChapterId).toBeNull();
    expect(parsed.lastChapterTitle).toBe('第2章 大比开炉');
  });

  it('拒绝空实体名、超长文本、非法状态与未知字段', () => {
    const base = { entryType: 'character_state', entityName: '林惊羽' };
    expect(createStoryLedgerEntrySchema.safeParse({ ...base, entityName: '   ' }).success).toBe(
      false,
    );
    expect(
      createStoryLedgerEntrySchema.safeParse({ ...base, entityName: 'x'.repeat(121) }).success,
    ).toBe(false);
    expect(
      createStoryLedgerEntrySchema.safeParse({ ...base, summary: 'x'.repeat(1001) }).success,
    ).toBe(false);
    expect(
      createStoryLedgerEntrySchema.safeParse({ ...base, evidence: 'x'.repeat(601) }).success,
    ).toBe(false);
    expect(createStoryLedgerEntrySchema.safeParse({ ...base, status: 'pending' }).success).toBe(
      false,
    );
    expect(createStoryLedgerEntrySchema.safeParse({ ...base, lastChapterId: 'ch-1' }).success).toBe(
      false,
    );
    expect(createStoryLedgerEntrySchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(createStoryLedgerEntrySchema.safeParse({}).success).toBe(false);
  });
});

describe('updateStoryLedgerEntrySchema', () => {
  it('接受任意单个字段更新', () => {
    expect(updateStoryLedgerEntrySchema.parse({ status: 'resolved' }).status).toBe('resolved');
    expect(updateStoryLedgerEntrySchema.parse({ summary: '  已回收  ' }).summary).toBe('已回收');
    expect(updateStoryLedgerEntrySchema.parse({ evidence: '' }).evidence).toBe('');
    expect(
      updateStoryLedgerEntrySchema.parse({ lastChapterId: null }).lastChapterId,
    ).toBeNull();
    expect(
      updateStoryLedgerEntrySchema.parse({ lastChapterTitle: '第9章 收网' }).lastChapterTitle,
    ).toBe('第9章 收网');
  });

  it('至少需要一个字段，且拒绝非法枚举与未知字段', () => {
    expect(updateStoryLedgerEntrySchema.safeParse({}).success).toBe(false);
    expect(updateStoryLedgerEntrySchema.safeParse({ status: 'unknown' }).success).toBe(false);
    expect(
      updateStoryLedgerEntrySchema.safeParse({ summary: 'x'.repeat(1001) }).success,
    ).toBe(false);
    expect(
      updateStoryLedgerEntrySchema.safeParse({ status: 'resolved', entityName: '改名' }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                              章节账本 AI 校准                                */
/* -------------------------------------------------------------------------- */

describe('reconcileChapterLedgerSchema / reconcileChapterLedgerResponseSchema', () => {
  it('空对象默认落盘且不带指令与温度', () => {
    const parsed = reconcileChapterLedgerSchema.parse({});
    expect(parsed.save).toBe(true);
    expect(parsed.instruction).toBeUndefined();
    expect(parsed.temperature).toBeUndefined();
  });

  it('接受仅预览模式与自定义指令', () => {
    const parsed = reconcileChapterLedgerSchema.parse({
      save: false,
      instruction: '  只关注伏笔推进  ',
      temperature: 0.4,
    });
    expect(parsed.save).toBe(false);
    expect(parsed.instruction).toBe('只关注伏笔推进');
    expect(parsed.temperature).toBe(0.4);
  });

  it('拒绝空指令、越界温度与超长指令', () => {
    expect(reconcileChapterLedgerSchema.safeParse({ instruction: '   ' }).success).toBe(false);
    expect(reconcileChapterLedgerSchema.safeParse({ instruction: 'x'.repeat(1001) }).success).toBe(
      false,
    );
    expect(reconcileChapterLedgerSchema.safeParse({ temperature: -0.1 }).success).toBe(false);
    expect(reconcileChapterLedgerSchema.safeParse({ temperature: 2.1 }).success).toBe(false);
    expect(reconcileChapterLedgerSchema.safeParse({ save: 'yes' }).success).toBe(false);
  });

  it('校准响应含计数 / 条目 / 用量 / 模型引用', () => {
    const parsed = reconcileChapterLedgerResponseSchema.parse({
      upsertedCount: 2,
      entries: [entryFixture],
      usage: {
        inputTokens: 1_200,
        outputTokens: 380,
        estimatedCostUsd: 0.00042,
        latencyMs: 2_100,
      },
      modelRef: 'openai/gpt-4o-mini',
      usageLogId: USAGE_LOG_ID,
    });
    expect(parsed.upsertedCount).toBe(2);
    expect(parsed.entries[0]?.entityName).toBe('金色丹纹');
    expect(parsed.usage.inputTokens).toBe(1_200);
    expect(parsed.modelRef).toBe('openai/gpt-4o-mini');
    expect(parsed.usageLogId).toBe(USAGE_LOG_ID);
  });

  it('校准响应允许 usageLogId 为 null，并拒绝缺失用量 / 空模型引用', () => {
    const base = {
      upsertedCount: 0,
      entries: [],
      usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, latencyMs: 0 },
      modelRef: 'local/bge-m3',
      usageLogId: null,
    };
    expect(reconcileChapterLedgerResponseSchema.parse(base).usageLogId).toBeNull();
    expect(
      reconcileChapterLedgerResponseSchema.safeParse({ ...base, upsertedCount: -1 }).success,
    ).toBe(false);
    expect(
      reconcileChapterLedgerResponseSchema.safeParse({ ...base, modelRef: '' }).success,
    ).toBe(false);
    expect(
      reconcileChapterLedgerResponseSchema.safeParse({ ...base, modelRef: 'x'.repeat(257) })
        .success,
    ).toBe(false);
    const withoutUsage: Partial<typeof base> = { ...base };
    delete withoutUsage.usage;
    expect(reconcileChapterLedgerResponseSchema.safeParse(withoutUsage).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                            全书语义记忆索引状态                              */
/* -------------------------------------------------------------------------- */

describe('bookMemoryStatusResponseSchema', () => {
  const statusFixture = {
    bookId: BOOK_ID,
    totalCards: 48,
    embeddedCards: 46,
    totalSummaries: 120,
    embeddedSummaries: 120,
    totalLedgerEntries: 17,
    activeLedgerEntries: 9,
    embeddingModelConfigured: true,
    embeddingModelRef: 'local/bge-m3',
  };

  it('接受完整索引状态', () => {
    const parsed = bookMemoryStatusResponseSchema.parse(statusFixture);
    expect(parsed.totalCards).toBe(48);
    expect(parsed.embeddedCards).toBe(46);
    expect(parsed.activeLedgerEntries).toBe(9);
    expect(parsed.embeddingModelConfigured).toBe(true);
    expect(parsed.embeddingModelRef).toBe('local/bge-m3');
  });

  it('未配置向量模型时模型引用为 null', () => {
    const parsed = bookMemoryStatusResponseSchema.parse({
      ...statusFixture,
      embeddedCards: 0,
      embeddedSummaries: 0,
      embeddingModelConfigured: false,
      embeddingModelRef: null,
    });
    expect(parsed.embeddingModelRef).toBeNull();
    expect(parsed.embeddedSummaries).toBe(0);
  });

  it('拒绝负计数、超长模型引用与未知字段', () => {
    expect(
      bookMemoryStatusResponseSchema.safeParse({ ...statusFixture, totalCards: -1 }).success,
    ).toBe(false);
    expect(
      bookMemoryStatusResponseSchema.safeParse({ ...statusFixture, embeddedSummaries: 1.5 })
        .success,
    ).toBe(false);
    expect(
      bookMemoryStatusResponseSchema.safeParse({
        ...statusFixture,
        embeddingModelRef: 'x'.repeat(257),
      }).success,
    ).toBe(false);
    expect(
      bookMemoryStatusResponseSchema.safeParse({ ...statusFixture, extra: 1 }).success,
    ).toBe(false);
  });
});

describe('reindexBookMemorySchema / reindexBookMemoryResponseSchema', () => {
  it('空对象表示使用默认向量模型且只补齐缺失向量', () => {
    const parsed = reindexBookMemorySchema.parse({});
    expect(parsed.modelId).toBeUndefined();
    expect(parsed.force).toBe(false);
  });

  it('支持指定模型与强制全量重建，并拒绝非法 UUID', () => {
    const parsed = reindexBookMemorySchema.parse({
      modelId: '55555555-5555-4555-8555-555555555555',
      force: true,
    });
    expect(parsed.force).toBe(true);
    expect(reindexBookMemorySchema.safeParse({ modelId: 'bge-m3' }).success).toBe(false);
    expect(reindexBookMemorySchema.safeParse({ force: 'yes' }).success).toBe(false);
    expect(reindexBookMemorySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('重建响应含索引 / 跳过计数、维度与用量', () => {
    const parsed = reindexBookMemoryResponseSchema.parse({
      bookId: BOOK_ID,
      indexedCards: 2,
      indexedSummaries: 10,
      skippedCards: 46,
      skippedSummaries: 110,
      modelRef: 'local/bge-m3',
      dimensions: 1024,
      inputTokens: 12_000,
      estimatedCostUsd: 0.0042,
      latencyMs: 3_400,
      usageLogId: USAGE_LOG_ID,
    });
    expect(parsed.dimensions).toBe(1024);
    expect(parsed.indexedSummaries).toBe(10);
    expect(parsed.skippedCards).toBe(46);
    expect(parsed.usageLogId).toBe(USAGE_LOG_ID);
    expect(
      reindexBookMemoryResponseSchema.parse({
        ...parsed,
        usageLogId: null,
      }).usageLogId,
    ).toBeNull();
  });

  it('拒绝负维度、空模型引用与小数延迟', () => {
    const base = {
      bookId: BOOK_ID,
      indexedCards: 0,
      indexedSummaries: 0,
      skippedCards: 0,
      skippedSummaries: 0,
      modelRef: 'local/bge-m3',
      dimensions: 1024,
      inputTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: 0,
      usageLogId: null,
    };
    expect(reindexBookMemoryResponseSchema.safeParse({ ...base, dimensions: -1 }).success).toBe(
      false,
    );
    expect(reindexBookMemoryResponseSchema.safeParse({ ...base, modelRef: '' }).success).toBe(
      false,
    );
    expect(reindexBookMemoryResponseSchema.safeParse({ ...base, latencyMs: 1.5 }).success).toBe(
      false,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                          混合语义检索（向量 + 关键词）                        */
/* -------------------------------------------------------------------------- */

describe('semanticMemorySearchSchema', () => {
  it('空对象缺少 query 时校验失败，limit 默认 8', () => {
    expect(semanticMemorySearchSchema.safeParse({}).success).toBe(false);
    const parsed = semanticMemorySearchSchema.parse({ query: '  那道金纹到底是什么  ' });
    expect(parsed.query).toBe('那道金纹到底是什么');
    expect(parsed.limit).toBe(8);
  });

  it('limit 边界为 1–20 且必须为整数', () => {
    expect(semanticMemorySearchSchema.parse({ query: '伏笔', limit: 1 }).limit).toBe(1);
    expect(semanticMemorySearchSchema.parse({ query: '伏笔', limit: 20 }).limit).toBe(20);
    expect(semanticMemorySearchSchema.safeParse({ query: '伏笔', limit: 0 }).success).toBe(false);
    expect(semanticMemorySearchSchema.safeParse({ query: '伏笔', limit: 21 }).success).toBe(false);
    expect(semanticMemorySearchSchema.safeParse({ query: '伏笔', limit: 8.5 }).success).toBe(false);
  });

  it('拒绝空查询、超长查询与未知字段', () => {
    expect(semanticMemorySearchSchema.safeParse({ query: '   ' }).success).toBe(false);
    expect(semanticMemorySearchSchema.safeParse({ query: 'x'.repeat(501) }).success).toBe(false);
    expect(semanticMemorySearchSchema.safeParse({ query: '伏笔', extra: 1 }).success).toBe(false);
  });
});

describe('semanticMemorySearchHitSchema / semanticMemorySearchResponseSchema', () => {
  const hitFixture = {
    kind: 'card',
    id: ENTRY_ID,
    title: '金色丹纹',
    snippet: '炼废丹渣里出现极细金纹……',
    categoryOrType: 'foreshadowing',
    score: 0.83,
    semanticScore: 0.91,
    matchedBy: 'hybrid',
  };

  it('命中来源仅含 card / summary / ledger', () => {
    expect(semanticMemoryHitKindSchema.options).toEqual(['card', 'summary', 'ledger']);
    expect(semanticMemoryHitKindSchema.safeParse('card').success).toBe(true);
    expect(semanticMemoryHitKindSchema.safeParse('chapter').success).toBe(false);
  });

  it('接受混合召回命中，允许 semanticScore 为 null 与负余弦', () => {
    const parsed = semanticMemorySearchHitSchema.parse(hitFixture);
    expect(parsed.score).toBe(0.83);
    expect(parsed.semanticScore).toBe(0.91);
    expect(parsed.matchedBy).toBe('hybrid');

    const keywordOnly = semanticMemorySearchHitSchema.parse({
      ...hitFixture,
      kind: 'summary',
      semanticScore: null,
      matchedBy: 'keyword',
    });
    expect(keywordOnly.semanticScore).toBeNull();
    expect(keywordOnly.matchedBy).toBe('keyword');

    expect(
      semanticMemorySearchHitSchema.parse({ ...hitFixture, semanticScore: -0.35 }).semanticScore,
    ).toBe(-0.35);
  });

  it('拒绝负得分、越界余弦、超长片段与非法匹配方式', () => {
    expect(semanticMemorySearchHitSchema.safeParse({ ...hitFixture, score: -0.1 }).success).toBe(
      false,
    );
    expect(
      semanticMemorySearchHitSchema.safeParse({ ...hitFixture, semanticScore: 1.1 }).success,
    ).toBe(false);
    expect(
      semanticMemorySearchHitSchema.safeParse({ ...hitFixture, semanticScore: -1.1 }).success,
    ).toBe(false);
    expect(
      semanticMemorySearchHitSchema.safeParse({ ...hitFixture, snippet: 'x'.repeat(601) }).success,
    ).toBe(false);
    expect(semanticMemorySearchHitSchema.safeParse({ ...hitFixture, title: '' }).success).toBe(
      false,
    );
    expect(
      semanticMemorySearchHitSchema.safeParse({
        ...hitFixture,
        categoryOrType: 'x'.repeat(65),
      }).success,
    ).toBe(false);
    expect(
      semanticMemorySearchHitSchema.safeParse({ ...hitFixture, matchedBy: 'fuzzy' }).success,
    ).toBe(false);
    expect(semanticMemorySearchHitSchema.safeParse({ ...hitFixture, extra: 1 }).success).toBe(
      false,
    );
  });

  it('检索响应携带降级标记与命中列表', () => {
    const parsed = semanticMemorySearchResponseSchema.parse({
      query: '那道金纹到底是什么',
      usedSemanticSearch: true,
      embeddingModelRef: 'local/bge-m3',
      hits: [hitFixture],
    });
    expect(parsed.usedSemanticSearch).toBe(true);
    expect(parsed.hits).toHaveLength(1);

    const degraded = semanticMemorySearchResponseSchema.parse({
      query: '那道金纹到底是什么',
      usedSemanticSearch: false,
      embeddingModelRef: null,
      hits: [],
    });
    expect(degraded.usedSemanticSearch).toBe(false);
    expect(degraded.embeddingModelRef).toBeNull();
    expect(degraded.hits).toEqual([]);
  });

  it('检索响应拒绝缺失字段、非法命中与超长模型引用', () => {
    const base = {
      query: '伏笔',
      usedSemanticSearch: false,
      embeddingModelRef: null,
      hits: [],
    };
    expect(semanticMemorySearchResponseSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      semanticMemorySearchResponseSchema.safeParse({ ...base, embeddingModelRef: 'x'.repeat(257) })
        .success,
    ).toBe(false);
    expect(
      semanticMemorySearchResponseSchema.safeParse({
        ...base,
        hits: [{ ...hitFixture, id: 'card-1' }],
      }).success,
    ).toBe(false);
    expect(semanticMemorySearchResponseSchema.safeParse({ query: '伏笔' }).success).toBe(false);
  });
});
