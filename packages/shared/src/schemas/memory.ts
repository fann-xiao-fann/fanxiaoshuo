import { z } from 'zod';
import {
  isoDateTimeSchema,
  nonNegativeIntSchema,
  tokenCountSchema,
  trimmedText,
  usdAmountSchema,
  uuidSchema,
} from './primitives.js';
import { aiUsageSummarySchema } from './book-bible.js';

/**
 * 长文记忆层共享契约（Change 8）：
 * - 人物状态 / 伏笔线索 / 世界事件账本（Story Ledger）的枚举、DTO、CRUD 与 AI 校准 Schema；
 * - 全书语义向量索引的覆盖率状态、重建与混合检索 Schema。
 *
 * 服务端（Drizzle 仓储 + `/books/:bookId/ledger*` 与 `/memory/*` 路由）、Worker（账本自动
 * upsert 与向量刷新）与前端（账本面板、语义检索调试台）必须共用此处的类型与中文标签，
 * 禁止各自定义重复结构。
 */

/* -------------------------------------------------------------------------- */
/*                              账本条目类型                                   */
/* -------------------------------------------------------------------------- */

/**
 * 账本条目类型：
 * - `character_state`：人物状态（身份、立场、能力、伤势、情感关系等）；
 * - `foreshadowing`：伏笔线索（埋设 → 推进 → 回收的追踪单元）；
 * - `world_event`：世界事件（势力变动、战争、天灾等客观事实）。
 */
export const STORY_LEDGER_ENTRY_TYPES = [
  'character_state',
  'foreshadowing',
  'world_event',
] as const;

export const storyLedgerEntryTypeSchema = z.enum(STORY_LEDGER_ENTRY_TYPES);

export type StoryLedgerEntryType = z.infer<typeof storyLedgerEntryTypeSchema>;

/** 账本条目类型中文展示名（账本面板筛选器与条目徽标共用）。 */
export const STORY_LEDGER_ENTRY_TYPE_LABELS = {
  character_state: '人物状态',
  foreshadowing: '伏笔线索',
  world_event: '世界事件',
} as const satisfies Record<StoryLedgerEntryType, string>;

/* -------------------------------------------------------------------------- */
/*                                账本条目状态                                 */
/* -------------------------------------------------------------------------- */

/**
 * 账本条目生命周期状态：
 * `active`（进行中）/ `planted`（已埋设）/ `progressed`（推进中）/ `resolved`（已回收）/ `abandoned`（已废弃）。
 */
export const STORY_LEDGER_STATUSES = [
  'active',
  'planted',
  'progressed',
  'resolved',
  'abandoned',
] as const;

export const storyLedgerStatusSchema = z.enum(STORY_LEDGER_STATUSES);

export type StoryLedgerStatus = z.infer<typeof storyLedgerStatusSchema>;

/** 账本条目状态中文展示名（状态徽标与筛选器共用）。 */
export const STORY_LEDGER_STATUS_LABELS = {
  active: '进行中',
  planted: '已埋设',
  progressed: '推进中',
  resolved: '已回收',
  abandoned: '已废弃',
} as const satisfies Record<StoryLedgerStatus, string>;

/** 仍活跃（需要注入上下文）的状态集合。 */
const ACTIVE_STORY_LEDGER_STATUSES = ['active', 'planted', 'progressed'] as const;

/**
 * 是否为「未完结 / 活跃」状态。
 * 上下文组装器只注入活跃条目，前端筛选「未回收」也复用此判定，避免字面量漂移。
 */
export function isActiveStoryLedgerStatus(status: StoryLedgerStatus): boolean {
  return (ACTIVE_STORY_LEDGER_STATUSES as readonly StoryLedgerStatus[]).includes(status);
}

/* -------------------------------------------------------------------------- */
/*                                账本条目来源                                 */
/* -------------------------------------------------------------------------- */

/** 账本条目来源：`manual` 作者手工维护 / `ai` 记忆管家（`lorekeeper`）自动校准。 */
export const STORY_LEDGER_SOURCES = ['manual', 'ai'] as const;

export const storyLedgerSourceSchema = z.enum(STORY_LEDGER_SOURCES);

export type StoryLedgerSource = z.infer<typeof storyLedgerSourceSchema>;

/* -------------------------------------------------------------------------- */
/*                                  账本 DTO                                   */
/* -------------------------------------------------------------------------- */

/** 实体名称长度上限（人物名 / 伏笔名 / 事件名）。 */
const MAX_LEDGER_ENTITY_NAME_LENGTH = 120;

/** 账本摘要长度上限。 */
const MAX_LEDGER_SUMMARY_LENGTH = 1_000;

/** 账本证据原文摘录长度上限。 */
const MAX_LEDGER_EVIDENCE_LENGTH = 600;

/** 最近出场章节标题长度上限（与 `chapters.title` 契约保持一致）。 */
const MAX_LEDGER_CHAPTER_TITLE_LENGTH = 120;

/** 账本关键字查询串长度上限。 */
const MAX_LEDGER_SEARCH_LENGTH = 120;

/** 记忆校准指令长度上限。 */
const MAX_RECONCILE_INSTRUCTION_LENGTH = 1_000;

/** 语义检索查询文本长度上限。 */
const MAX_MEMORY_QUERY_LENGTH = 500;

/** 语义检索命中片段长度上限。 */
const MAX_MEMORY_SNIPPET_LENGTH = 600;

/** 语义检索命中标题长度上限。 */
const MAX_MEMORY_HIT_TITLE_LENGTH = 200;

/** 语义检索命中分类 / 类型标识长度上限。 */
const MAX_MEMORY_HIT_CATEGORY_LENGTH = 64;

/** 语义检索默认返回条数。 */
const DEFAULT_MEMORY_SEARCH_LIMIT = 8;

/** 语义检索返回条数上限（防御性上限，避免一次性拖垮上下文与前端渲染）。 */
const MAX_MEMORY_SEARCH_LIMIT = 20;

/** 模型引用 `provider/modelId` 长度上限。 */
const MAX_MODEL_REF_LENGTH = 256;

/**
 * 账本条目 DTO。
 * 同一作品内以 `(bookId, entryType, entityName)` 幂等唯一，绝不随连载产生重复脏行。
 */
export const storyLedgerEntryDtoSchema = z
  .strictObject({
    id: uuidSchema,
    bookId: uuidSchema,
    /** 条目类型（人物状态 / 伏笔线索 / 世界事件） */
    entryType: storyLedgerEntryTypeSchema,
    /** 实体名称（人物名 / 伏笔名 / 事件名） */
    entityName: z.string().min(1).max(MAX_LEDGER_ENTITY_NAME_LENGTH),
    status: storyLedgerStatusSchema,
    /** 当前状态摘要 */
    summary: z.string().max(MAX_LEDGER_SUMMARY_LENGTH),
    /** 支撑该状态的正文证据摘录 */
    evidence: z.string().max(MAX_LEDGER_EVIDENCE_LENGTH),
    /** 最近一次出场章节 ID（从未出场为 null） */
    lastChapterId: uuidSchema.nullable(),
    /** 最近一次出场章节标题快照 */
    lastChapterTitle: z.string().max(MAX_LEDGER_CHAPTER_TITLE_LENGTH),
    /** 条目来源（手工维护 / AI 校准） */
    source: storyLedgerSourceSchema,
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .describe('账本条目 DTO（人物状态 / 伏笔线索 / 世界事件）');

export type StoryLedgerEntryDto = z.infer<typeof storyLedgerEntryDtoSchema>;

/* -------------------------------------------------------------------------- */
/*                            查询串辅助（空串降级）                            */
/* -------------------------------------------------------------------------- */

/** 空字符串 / null 查询参数视为「未传」（Fastify 会把 `?q=` 解析为空串）。 */
function emptyToUndefined<S extends z.ZodType>(schema: S) {
  return z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? undefined : value),
    schema,
  );
}

/** `GET /api/v1/books/:bookId/ledger` 查询串（类型 / 状态 / 关键字）。 */
export const storyLedgerListQuerySchema = z
  .strictObject({
    entryType: emptyToUndefined(storyLedgerEntryTypeSchema.optional()),
    status: emptyToUndefined(storyLedgerStatusSchema.optional()),
    /** 实体名称 / 摘要 / 证据关键字（服务端做大小写不敏感模糊匹配） */
    q: emptyToUndefined(z.string().trim().max(MAX_LEDGER_SEARCH_LENGTH).optional()),
  })
  .describe('账本条目列表查询（类型 / 状态 / 关键字）');

export type StoryLedgerListQuery = z.infer<typeof storyLedgerListQuerySchema>;
export type StoryLedgerListQueryPayload = z.input<typeof storyLedgerListQuerySchema>;

/** `GET /api/v1/books/:bookId/ledger` 响应。 */
export const storyLedgerListResponseSchema = z
  .strictObject({
    items: z.array(storyLedgerEntryDtoSchema),
    total: nonNegativeIntSchema,
  })
  .describe('账本条目列表响应');

export type StoryLedgerListResponse = z.infer<typeof storyLedgerListResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                              账本 CRUD 请求                                 */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/v1/books/:bookId/ledger` 请求体。
 * 服务端按 `(bookId, entryType, entityName)` 幂等 upsert：已存在则更新状态与摘要。
 */
export const createStoryLedgerEntrySchema = z
  .strictObject({
    entryType: storyLedgerEntryTypeSchema,
    entityName: trimmedText(MAX_LEDGER_ENTITY_NAME_LENGTH),
    status: storyLedgerStatusSchema.default('active'),
    summary: z.string().trim().max(MAX_LEDGER_SUMMARY_LENGTH).default(''),
    evidence: z.string().trim().max(MAX_LEDGER_EVIDENCE_LENGTH).default(''),
    /** 最近出场章节 ID（可空） */
    lastChapterId: uuidSchema.nullable().optional(),
    /** 最近出场章节标题快照 */
    lastChapterTitle: z.string().trim().max(MAX_LEDGER_CHAPTER_TITLE_LENGTH).optional(),
  })
  .describe('新增 / 幂等更新账本条目请求');

export type CreateStoryLedgerEntryInput = z.infer<typeof createStoryLedgerEntrySchema>;
export type CreateStoryLedgerEntryInputPayload = z.input<typeof createStoryLedgerEntrySchema>;

/** `PATCH /api/v1/books/:bookId/ledger/:entryId` 请求体（至少提供一个待更新字段）。 */
export const updateStoryLedgerEntrySchema = z
  .strictObject({
    status: storyLedgerStatusSchema.optional(),
    summary: z.string().trim().max(MAX_LEDGER_SUMMARY_LENGTH).optional(),
    evidence: z.string().trim().max(MAX_LEDGER_EVIDENCE_LENGTH).optional(),
    lastChapterId: uuidSchema.nullable().optional(),
    lastChapterTitle: z.string().trim().max(MAX_LEDGER_CHAPTER_TITLE_LENGTH).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: '至少需要提供一个待更新字段',
  })
  .describe('编辑账本条目请求');

export type UpdateStoryLedgerEntryInput = z.infer<typeof updateStoryLedgerEntrySchema>;
export type UpdateStoryLedgerEntryInputPayload = z.input<typeof updateStoryLedgerEntrySchema>;

/* -------------------------------------------------------------------------- */
/*                              章节账本 AI 校准                                */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/v1/chapters/:chapterId/ledger/reconcile` 请求体。
 * 经 `lorekeeper` 角色从本章正文抽取人物状态变化与伏笔推进，幂等 upsert 账本。
 */
export const reconcileChapterLedgerSchema = z
  .strictObject({
    /** true = 校准结果直接落盘；false = 仅返回预览 */
    save: z.boolean().default(true),
    /** 额外校准指令（如「本次只关注伏笔，不改人物状态」） */
    instruction: trimmedText(MAX_RECONCILE_INSTRUCTION_LENGTH).optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .describe('从章节正文 AI 校准账本请求');

export type ReconcileChapterLedgerInput = z.infer<typeof reconcileChapterLedgerSchema>;
export type ReconcileChapterLedgerInputPayload = z.input<typeof reconcileChapterLedgerSchema>;

/** `POST /api/v1/chapters/:chapterId/ledger/reconcile` 响应。 */
export const reconcileChapterLedgerResponseSchema = z
  .strictObject({
    /** 本次新增或更新的账本条目数 */
    upsertedCount: nonNegativeIntSchema,
    /** 写入后的账本条目（按服务端返回顺序） */
    entries: z.array(storyLedgerEntryDtoSchema),
    usage: aiUsageSummarySchema,
    modelRef: z.string().min(1).max(MAX_MODEL_REF_LENGTH),
    /** 审计日志 ID；落盘失败时为 null（不影响校准结果返回） */
    usageLogId: uuidSchema.nullable(),
  })
  .describe('章节账本 AI 校准响应');

export type ReconcileChapterLedgerResponse = z.infer<typeof reconcileChapterLedgerResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                            全书语义记忆索引状态                              */
/* -------------------------------------------------------------------------- */

/** `GET /api/v1/books/:bookId/memory/status` 响应（向量索引覆盖率）。 */
export const bookMemoryStatusResponseSchema = z
  .strictObject({
    bookId: uuidSchema,
    /** 设定卡总数 */
    totalCards: nonNegativeIntSchema,
    /** 已生成向量的设定卡数 */
    embeddedCards: nonNegativeIntSchema,
    /** 章节摘要总数 */
    totalSummaries: nonNegativeIntSchema,
    /** 已生成向量的章节摘要数 */
    embeddedSummaries: nonNegativeIntSchema,
    /** 账本条目总数 */
    totalLedgerEntries: nonNegativeIntSchema,
    /** 仍活跃（活跃 / 已埋设 / 推进中）的账本条目数 */
    activeLedgerEntries: nonNegativeIntSchema,
    /** 是否存在启用中的语义向量模型 */
    embeddingModelConfigured: z.boolean(),
    /** 当前默认向量模型引用 `provider/modelId`，未配置时为 null */
    embeddingModelRef: z.string().max(MAX_MODEL_REF_LENGTH).nullable(),
  })
  .describe('全书语义记忆索引状态响应');

export type BookMemoryStatusResponse = z.infer<typeof bookMemoryStatusResponseSchema>;

/** `POST /api/v1/books/:bookId/memory/reindex` 请求体。 */
export const reindexBookMemorySchema = z
  .strictObject({
    /** 指定语义向量模型 ID；不传则使用默认启用的向量模型 */
    modelId: uuidSchema.optional(),
    /** true = 忽略既有向量全量重建；false = 只补齐缺失向量 */
    force: z.boolean().default(false),
  })
  .describe('全书设定卡与章节摘要向量索引重建请求');

export type ReindexBookMemoryInput = z.infer<typeof reindexBookMemorySchema>;
export type ReindexBookMemoryInputPayload = z.input<typeof reindexBookMemorySchema>;

/** `POST /api/v1/books/:bookId/memory/reindex` 响应。 */
export const reindexBookMemoryResponseSchema = z
  .strictObject({
    bookId: uuidSchema,
    /** 本次成功写入向量的设定卡数 */
    indexedCards: nonNegativeIntSchema,
    /** 本次成功写入向量的章节摘要数 */
    indexedSummaries: nonNegativeIntSchema,
    /** 跳过（已有向量且未 force）的设定卡数 */
    skippedCards: nonNegativeIntSchema,
    /** 跳过（已有向量且未 force）的章节摘要数 */
    skippedSummaries: nonNegativeIntSchema,
    modelRef: z.string().min(1).max(MAX_MODEL_REF_LENGTH),
    /** 向量维度（供前端展示与模型自检） */
    dimensions: nonNegativeIntSchema,
    inputTokens: tokenCountSchema,
    estimatedCostUsd: usdAmountSchema,
    latencyMs: nonNegativeIntSchema,
    /** 审计日志 ID；落盘失败时为 null */
    usageLogId: uuidSchema.nullable(),
  })
  .describe('全书向量索引重建响应');

export type ReindexBookMemoryResponse = z.infer<typeof reindexBookMemoryResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                          混合语义检索（向量 + 关键词）                        */
/* -------------------------------------------------------------------------- */

/** `POST /api/v1/books/:bookId/memory/search` 请求体。 */
export const semanticMemorySearchSchema = z
  .strictObject({
    query: trimmedText(MAX_MEMORY_QUERY_LENGTH),
    /** 返回条数上限（默认 8，最多 20） */
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_MEMORY_SEARCH_LIMIT)
      .default(DEFAULT_MEMORY_SEARCH_LIMIT),
  })
  .describe('全书混合语义检索请求');

export type SemanticMemorySearchInput = z.infer<typeof semanticMemorySearchSchema>;
export type SemanticMemorySearchInputPayload = z.input<typeof semanticMemorySearchSchema>;

/** 命中来源：设定卡 / 章节摘要 / 账本条目。 */
export const semanticMemoryHitKindSchema = z.enum(['card', 'summary', 'ledger']);

export type SemanticMemoryHitKind = z.infer<typeof semanticMemoryHitKindSchema>;

/** 命中匹配方式：混合召回 / 纯向量 / 纯关键词（无 Embedding 模型时降级关键词）。 */
export const SEMANTIC_MEMORY_MATCH_MODES = ['hybrid', 'semantic', 'keyword'] as const;

export const semanticMemoryMatchedBySchema = z.enum(SEMANTIC_MEMORY_MATCH_MODES);

export type SemanticMemoryMatchedBy = z.infer<typeof semanticMemoryMatchedBySchema>;

/** 混合检索单条命中。 */
export const semanticMemorySearchHitSchema = z
  .strictObject({
    kind: semanticMemoryHitKindSchema,
    id: uuidSchema,
    title: z.string().min(1).max(MAX_MEMORY_HIT_TITLE_LENGTH),
    /** 命中片段（截断展示） */
    snippet: z.string().max(MAX_MEMORY_SNIPPET_LENGTH),
    /** 设定卡分类 / 账本类型标识（章节摘要为空串） */
    categoryOrType: z.string().max(MAX_MEMORY_HIT_CATEGORY_LENGTH),
    /** 融合后的最终排序得分（非负，越大越相关） */
    score: z.number().min(0),
    /** 余弦相似度（-1 ~ 1）；未参与向量召回时为 null */
    semanticScore: z.number().min(-1).max(1).nullable(),
    matchedBy: semanticMemoryMatchedBySchema,
  })
  .describe('混合语义检索单条命中');

export type SemanticMemorySearchHit = z.infer<typeof semanticMemorySearchHitSchema>;

/** `POST /api/v1/books/:bookId/memory/search` 响应。 */
export const semanticMemorySearchResponseSchema = z
  .strictObject({
    /** 原始查询文本 */
    query: z.string(),
    /** 本次是否实际执行了向量召回（无可用向量模型时为 false） */
    usedSemanticSearch: z.boolean(),
    /** 实际使用的向量模型引用，未使用时为 null */
    embeddingModelRef: z.string().max(MAX_MODEL_REF_LENGTH).nullable(),
    hits: z.array(semanticMemorySearchHitSchema),
  })
  .describe('全书混合语义检索响应');

export type SemanticMemorySearchResponse = z.infer<typeof semanticMemorySearchResponseSchema>;
