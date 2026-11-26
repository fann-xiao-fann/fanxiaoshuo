import { z } from 'zod';
import { agentRoleSchema } from '../constants/agent-roles.js';
import { MAX_CHAPTER_CONTENT_LENGTH } from '../constants/books.js';
import {
  DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_CATALOG_BATCH,
  MAX_REFERENCE_CHAPTERS_PER_IMPORT,
  MAX_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_MANUAL_CHAPTERS,
  MAX_REFERENCE_TEXT_BYTES,
  REFERENCE_IMPORT_ENCODINGS,
  REFERENCE_PLATFORMS,
  REFERENCE_SOURCE_TYPES,
} from '../constants/library.js';
import { PAGINATION } from '../constants/runtime.js';
import {
  isoDateTimeSchema,
  nonNegativeIntSchema,
  tokenCountSchema,
  trimmedText,
  usdAmountSchema,
  uuidSchema,
} from './primitives.js';

/**
 * 参考书库与 AI 拆书蓝图共享契约（Change 6）。
 *
 * 涵盖：参考书 / 样章 / 拆书蓝图 DTO、4 种本地合规导入请求、
 * 书库与蓝图分页查询，以及作品 ↔ 蓝图绑定请求。
 *
 * 全部请求体与响应体一律使用 `z.strictObject`：未知字段直接拒绝，
 * 避免前端、服务端与 Worker 之间出现静默字段漂移。
 */

/* -------------------------------------------------------------------------- */
/*                                  长度上限                                   */
/* -------------------------------------------------------------------------- */

/** 参考书 / 样章 / 蓝图标题长度上限。 */
export const REFERENCE_TITLE_MAX_LENGTH = 200;

/** 参考书作者长度上限。 */
export const REFERENCE_AUTHOR_MAX_LENGTH = 120;

/** 参考书题材长度上限。 */
export const REFERENCE_GENRE_MAX_LENGTH = 80;

/** 参考书简介长度上限。 */
export const REFERENCE_SYNOPSIS_MAX_LENGTH = 5_000;

/** 拆书蓝图摘要长度上限。 */
export const REFERENCE_BLUEPRINT_SUMMARY_MAX_LENGTH = 5_000;

/** 浓缩风格指令 `promptDirective` 长度上限（直接进入写作上下文，必须精炼）。 */
export const REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH = 3_000;

/** 拆书附加关注点 `focusNote` 长度上限。 */
export const REFERENCE_FOCUS_NOTE_MAX_LENGTH = 1_000;

/** 单本参考书标签数量与单条长度上限。 */
const MAX_REFERENCE_TAGS_COUNT = 20;
const MAX_REFERENCE_TAG_LENGTH = 30;

/** 人物原型条目数量上限。 */
const MAX_CHARACTER_ARCHETYPES_COUNT = 8;

/** 文风 DNA 中「标志性手法 / 禁用套话」条目数量与长度上限。 */
const MAX_STYLE_ITEMS_COUNT = 12;
const MAX_STYLE_ITEM_LENGTH = 120;

/** 拆书蓝图模型标识长度上限（`provider/model` 形态）。 */
const MAX_MODEL_REF_LENGTH = 256;

/** 书单备注长度上限。 */
const MAX_CATALOG_NOTES_LENGTH = 1_000;

/** 热度 / 状态等文本型市场指标长度上限。 */
const MAX_METRIC_LABEL_LENGTH = 64;

/** Base64 载荷上限（≈ 4 MB 原文按 4/3 膨胀 + 少量填充）。 */
const MAX_BASE64_LENGTH = Math.ceil((MAX_REFERENCE_TEXT_BYTES * 4) / 3) + 16;

/** 单章正文长度上限（与编辑器正文上限保持一致）。 */
const MAX_REFERENCE_CHAPTER_CONTENT_LENGTH = MAX_CHAPTER_CONTENT_LENGTH;

/* -------------------------------------------------------------------------- */
/*                                  枚举 Schema                                */
/* -------------------------------------------------------------------------- */

export const referencePlatformSchema = z.enum(REFERENCE_PLATFORMS);

export type ReferencePlatformDto = z.infer<typeof referencePlatformSchema>;

export const referenceSourceTypeSchema = z.enum(REFERENCE_SOURCE_TYPES);

export type ReferenceSourceTypeDto = z.infer<typeof referenceSourceTypeSchema>;

export const referenceImportEncodingSchema = z.enum(REFERENCE_IMPORT_ENCODINGS);

export type ReferenceImportEncodingDto = z.infer<typeof referenceImportEncodingSchema>;

/** 书单导入格式：JSON 结构化条目 或 CSV 文本。 */
export const referenceCatalogFormatSchema = z.enum(['json', 'csv']);

export type ReferenceCatalogFormat = z.infer<typeof referenceCatalogFormatSchema>;

/* -------------------------------------------------------------------------- */
/*                                 基础片段                                    */
/* -------------------------------------------------------------------------- */

/** 参考书标签集合（去空白、去重由调用方保证，Schema 只约束形态与上限）。 */
const referenceTagsSchema = z.array(trimmedText(MAX_REFERENCE_TAG_LENGTH)).max(MAX_REFERENCE_TAGS_COUNT);

/** Base64 载荷（允许换行，禁止非法字符）。 */
const base64PayloadSchema = z
  .string()
  .trim()
  .min(1, 'Base64 内容不能为空')
  .max(MAX_BASE64_LENGTH, '内容超过 4 MB 上限')
  .regex(/^[A-Za-z0-9+/=\s]+$/, '必须是合法的 Base64 编码内容');

/**
 * 市场指标（全部可选，来自用户本地整理的书单备注，不参与任何自动抓取）。
 * 数值型指标允许 `null`，表示「书单未提供」。
 */
export const referenceBookMetricsSchema = z
  .strictObject({
    /** 书单标注字数（如「120 万字」解析后的整数） */
    wordCountHint: nonNegativeIntSchema.nullable().optional(),
    /** 书单标注评分（0–10，允许一位小数） */
    rating: z.number().min(0).max(10).nullable().optional(),
    /** 热度 / 收藏等自由文本（保留原始表述，如「收藏 12 万」） */
    heatScore: z.string().trim().max(MAX_METRIC_LABEL_LENGTH).optional(),
    /** 连载状态原始标签（如「连载中」「已完结」） */
    statusLabel: z.string().trim().max(MAX_METRIC_LABEL_LENGTH).optional(),
    /** 用户备注 */
    notes: z.string().trim().max(MAX_CATALOG_NOTES_LENGTH).optional(),
  })
  .describe('参考书市场指标（全部来自本地书单，可选）');

export type ReferenceBookMetrics = z.infer<typeof referenceBookMetricsSchema>;

/* -------------------------------------------------------------------------- */
/*                                  样章 DTO                                   */
/* -------------------------------------------------------------------------- */

/** 样章目录项（列表 / 详情内嵌，不含正文，避免列表响应过大）。 */
export const referenceChapterSummarySchema = z
  .strictObject({
    id: uuidSchema,
    referenceBookId: uuidSchema,
    /** 章节序号：从 0 开始（与导入顺序严格一致） */
    chapterIndex: nonNegativeIntSchema,
    title: z.string().min(1).max(REFERENCE_TITLE_MAX_LENGTH),
    /** 服务端按 `countNovelWords` 重新统计，不信任客户端上报值 */
    wordCount: nonNegativeIntSchema,
    createdAt: isoDateTimeSchema,
  })
  .describe('参考书样章目录项（不含正文）');

export type ReferenceChapterSummary = z.infer<typeof referenceChapterSummarySchema>;

/** 单章按需阅读响应（继承目录项 + 完整正文）。 */
export const referenceChapterDetailSchema = z
  .strictObject({
    ...referenceChapterSummarySchema.shape,
    contentText: z.string().max(MAX_REFERENCE_CHAPTER_CONTENT_LENGTH),
  })
  .describe('参考书样章详情（含正文）');

export type ReferenceChapterDetail = z.infer<typeof referenceChapterDetailSchema>;

/* -------------------------------------------------------------------------- */
/*                                 参考书 DTO                                  */
/* -------------------------------------------------------------------------- */

/** 参考书 DTO（书库列表与详情头部共用）。 */
export const referenceBookSummarySchema = z
  .strictObject({
    id: uuidSchema,
    title: z.string().min(1).max(REFERENCE_TITLE_MAX_LENGTH),
    author: z.string().max(REFERENCE_AUTHOR_MAX_LENGTH),
    platform: referencePlatformSchema,
    genre: z.string().max(REFERENCE_GENRE_MAX_LENGTH),
    tags: referenceTagsSchema,
    synopsis: z.string().max(REFERENCE_SYNOPSIS_MAX_LENGTH),
    sourceType: referenceSourceTypeSchema,
    metrics: referenceBookMetricsSchema,
    /** 已导入样章数量 */
    chapterCount: nonNegativeIntSchema,
    /** 全部样章字数汇总（服务端重算） */
    totalWordCount: nonNegativeIntSchema,
    /** 是否已生成至少一份拆书蓝图 */
    hasBlueprint: z.boolean(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .describe('参考书 DTO（含样章数与总字数聚合）');

export type ReferenceBookSummary = z.infer<typeof referenceBookSummarySchema>;

/* -------------------------------------------------------------------------- */
/*                              拆书蓝图结构 DTO                                */
/* -------------------------------------------------------------------------- */

/** 黄金三章图谱：开篇钩子 + 前三章目标 + 节奏曲线。 */
export const goldenThreeChaptersSchema = z
  .strictObject({
    /** 开篇 300 字内抓住读者的钩子设计 */
    openingHook: z.string().max(600),
    /** 第一章核心目标（交代什么、抛出什么悬念） */
    chapter1Goal: z.string().max(500),
    /** 第二章核心目标（加压 / 反转 / 首次爽点） */
    chapter2Goal: z.string().max(500),
    /** 第三章核心目标（首个闭环与追读锚点） */
    chapter3Goal: z.string().max(500),
    /** 三章节奏曲线（情绪张力 / 信息密度的推进描述） */
    pacingCurve: z.string().max(1_200),
  })
  .describe('黄金三章节奏图谱');

export type GoldenThreeChapters = z.infer<typeof goldenThreeChaptersSchema>;

/** 文风 DNA：视角、句式节奏、对话占比、情绪基调、标志手法与禁用套话。 */
export const styleDnaSchema = z
  .strictObject({
    pov: z.string().max(200),
    sentenceRhythm: z.string().max(500),
    /** 对话占比描述（如「对话约 40%，以短句交锋推进」） */
    dialogueRatio: z.string().max(300),
    emotionalTone: z.string().max(300),
    signatureTechniques: z.array(z.string().max(MAX_STYLE_ITEM_LENGTH)).max(MAX_STYLE_ITEMS_COUNT),
    /** 必须规避的模板化套话（原创性护栏） */
    forbiddenCliches: z.array(z.string().max(MAX_STYLE_ITEM_LENGTH)).max(MAX_STYLE_ITEMS_COUNT),
  })
  .describe('文风 DNA（可复用的风格规律，不含原著专有名词）');

export type StyleDna = z.infer<typeof styleDnaSchema>;

/** 冲突循环：核心矛盾闭环、钩子密度、兑现方式与章末悬念公式。 */
export const conflictPatternSchema = z
  .strictObject({
    /** 全书重复使用的核心冲突循环（如「轻视 → 压制 → 反打 → 升级」） */
    coreLoop: z.string().max(600),
    /** 平均每章钩子数量与分布描述 */
    hookDensity: z.string().max(300),
    /** 爽点 / 情绪兑现节奏（多久兑现一次） */
    payoffStyle: z.string().max(500),
    /** 章末悬崖式钩子的可复用公式 */
    cliffhangerFormula: z.string().max(600),
  })
  .describe('冲突循环公式');

export type ConflictPattern = z.infer<typeof conflictPatternSchema>;

/** 抽象人物原型（只描述功能位与关系张力，禁止照搬原著人名）。 */
export const characterArchetypeSchema = z
  .strictObject({
    /** 功能位（如「开局被低估的少年」「伪善的仲裁者」） */
    roleType: z.string().max(120),
    /** 性格与能力特征 */
    traits: z.string().max(500),
    /** 与主角的关系张力与推动剧情的方式 */
    dynamicWithProtagonist: z.string().max(500),
  })
  .describe('抽象人物原型');

export type CharacterArchetype = z.infer<typeof characterArchetypeSchema>;

/**
 * AI 拆书蓝图核心数据（`packages/agents` 结构化输出必须 100% 满足该 Schema）。
 *
 * 硬性原创护栏：`promptDirective` 只沉淀节奏与文风规律，
 * 严禁包含原著专有名词、人物姓名或具体桥段。
 */
export const referenceBlueprintDataSchema = z
  .strictObject({
    goldenThreeChapters: goldenThreeChaptersSchema,
    styleDna: styleDnaSchema,
    conflictPattern: conflictPatternSchema,
    characterArchetypes: z
      .array(characterArchetypeSchema)
      .max(MAX_CHARACTER_ARCHETYPES_COUNT)
      .default([]),
    /** 核心浓缩风格指令（可直接拼入写作提示词） */
    promptDirective: z.string().max(REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH),
  })
  .describe('AI 拆书蓝图核心数据');

export type ReferenceBlueprintData = z.infer<typeof referenceBlueprintDataSchema>;

/** 拆书蓝图持久化 DTO（`referenceBookId` 为 `null` 表示原参考书已被清理，蓝图独立存活）。 */
export const referenceBlueprintDtoSchema = z
  .strictObject({
    id: uuidSchema,
    referenceBookId: uuidSchema.nullable(),
    title: z.string().min(1).max(REFERENCE_TITLE_MAX_LENGTH),
    platformFlavor: referencePlatformSchema,
    genre: z.string().max(REFERENCE_GENRE_MAX_LENGTH),
    summary: z.string().max(REFERENCE_BLUEPRINT_SUMMARY_MAX_LENGTH),
    blueprint: referenceBlueprintDataSchema,
    /** 实际参与拆书的样章数量 */
    analyzedChapters: nonNegativeIntSchema,
    /** 执行拆书的模型标识（`provider/model`） */
    modelRef: z.string().max(MAX_MODEL_REF_LENGTH).nullable(),
    inputTokens: tokenCountSchema,
    outputTokens: tokenCountSchema,
    estimatedCostUsd: usdAmountSchema,
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .describe('拆书蓝图 DTO');

export type ReferenceBlueprintDto = z.infer<typeof referenceBlueprintDtoSchema>;

/** 参考书详情（继承摘要 + 样章目录 + 由本书拆出的蓝图列表，均不含正文）。 */
export const referenceBookDetailSchema = z
  .strictObject({
    ...referenceBookSummarySchema.shape,
    chapters: z.array(referenceChapterSummarySchema).max(MAX_REFERENCE_CHAPTERS_PER_IMPORT),
    blueprints: z.array(referenceBlueprintDtoSchema),
  })
  .describe('参考书详情 DTO');

export type ReferenceBookDetail = z.infer<typeof referenceBookDetailSchema>;

/* -------------------------------------------------------------------------- */
/*                               创建与导入请求                                 */
/* -------------------------------------------------------------------------- */

/** 手工新建参考书时可附带的样章条目。 */
export const referenceChapterInputSchema = z
  .strictObject({
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH),
    contentText: z.string().max(MAX_REFERENCE_CHAPTER_CONTENT_LENGTH),
  })
  .describe('手工录入样章');

export type ReferenceChapterInput = z.infer<typeof referenceChapterInputSchema>;

/** `POST /api/v1/library/books` 请求体（手工录入 / 粘贴样章）。 */
export const createReferenceBookSchema = z
  .strictObject({
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH),
    author: z.string().trim().max(REFERENCE_AUTHOR_MAX_LENGTH).default(''),
    platform: referencePlatformSchema.default('other'),
    genre: z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).default(''),
    tags: referenceTagsSchema.default([]),
    synopsis: z.string().trim().max(REFERENCE_SYNOPSIS_MAX_LENGTH).default(''),
    sourceType: referenceSourceTypeSchema.default('manual_paste'),
    metrics: referenceBookMetricsSchema.default({}),
    chapters: z.array(referenceChapterInputSchema).max(MAX_REFERENCE_MANUAL_CHAPTERS).default([]),
  })
  .describe('手工新建参考书请求');

export type CreateReferenceBookInput = z.infer<typeof createReferenceBookSchema>;
export type CreateReferenceBookInputPayload = z.input<typeof createReferenceBookSchema>;

/**
 * `POST /api/v1/library/books/import-text` 请求体（TXT / Markdown）。
 *
 * `rawText`（已解码文本）与 `contentBase64`（原始文件字节）必须二选一：
 * 前者用于前端直接粘贴，后者用于文件上传（服务端按 `encoding` 解码）。
 */
export const importReferenceTextSchema = z
  .strictObject({
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH),
    author: z.string().trim().max(REFERENCE_AUTHOR_MAX_LENGTH).default(''),
    platform: referencePlatformSchema.default('other'),
    genre: z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).default(''),
    tags: referenceTagsSchema.default([]),
    synopsis: z.string().trim().max(REFERENCE_SYNOPSIS_MAX_LENGTH).default(''),
    /** 已解码的纯文本（与 `contentBase64` 二选一） */
    rawText: z.string().max(MAX_REFERENCE_TEXT_BYTES).optional(),
    /** 原始文件字节的 Base64（与 `rawText` 二选一） */
    contentBase64: base64PayloadSchema.optional(),
    encoding: referenceImportEncodingSchema.default('auto'),
  })
  .refine(
    (value) => {
      const hasRawText = (value.rawText ?? '').trim().length > 0;
      const hasBase64 = (value.contentBase64 ?? '').trim().length > 0;
      return hasRawText !== hasBase64;
    },
    {
      message: 'rawText 与 contentBase64 必须且仅提供一个',
      path: ['rawText'],
    },
  )
  .describe('导入 TXT / Markdown 参考书请求');

export type ImportReferenceTextInput = z.infer<typeof importReferenceTextSchema>;
export type ImportReferenceTextInputPayload = z.input<typeof importReferenceTextSchema>;

/** `POST /api/v1/library/books/import-epub` 请求体（标准 EPUB 文件 Base64）。 */
export const importReferenceEpubSchema = z
  .strictObject({
    /** 省略时取 EPUB OPF 元信息中的书名 */
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH).optional(),
    /** 省略时取 OPF 元信息中的 creator */
    author: z.string().trim().max(REFERENCE_AUTHOR_MAX_LENGTH).default(''),
    platform: referencePlatformSchema.default('other'),
    genre: z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).default(''),
    tags: referenceTagsSchema.default([]),
    synopsis: z.string().trim().max(REFERENCE_SYNOPSIS_MAX_LENGTH).default(''),
    fileBase64: base64PayloadSchema,
  })
  .describe('导入 EPUB 参考书请求');

export type ImportReferenceEpubInput = z.infer<typeof importReferenceEpubSchema>;
export type ImportReferenceEpubInputPayload = z.input<typeof importReferenceEpubSchema>;

/** 书单批量导入的单个条目（CSV 一行 / JSON 一项）。 */
export const importReferenceCatalogItemSchema = z
  .strictObject({
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH),
    author: z.string().trim().max(REFERENCE_AUTHOR_MAX_LENGTH).default(''),
    platform: referencePlatformSchema.default('other'),
    genre: z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).default(''),
    tags: referenceTagsSchema.default([]),
    synopsis: z.string().trim().max(REFERENCE_SYNOPSIS_MAX_LENGTH).default(''),
    wordCountHint: nonNegativeIntSchema.nullable().optional(),
    rating: z.number().min(0).max(10).nullable().optional(),
    heatScore: z.string().trim().max(MAX_METRIC_LABEL_LENGTH).optional(),
    statusLabel: z.string().trim().max(MAX_METRIC_LABEL_LENGTH).optional(),
    notes: z.string().trim().max(MAX_CATALOG_NOTES_LENGTH).optional(),
  })
  .describe('书单导入条目');

export type ImportReferenceCatalogItem = z.infer<typeof importReferenceCatalogItemSchema>;
export type ImportReferenceCatalogItemPayload = z.input<typeof importReferenceCatalogItemSchema>;

/**
 * `POST /api/v1/library/books/import-catalog` 请求体。
 *
 * `format: 'json'` 时使用 `items`（1–100 项），`format: 'csv'` 时使用 `csvText`；
 * 两者互斥，由 `refine` 强制校验对应载荷非空。
 */
export const importReferenceCatalogSchema = z
  .strictObject({
    format: referenceCatalogFormatSchema,
    items: z
      .array(importReferenceCatalogItemSchema)
      .min(1)
      .max(MAX_REFERENCE_CATALOG_BATCH)
      .optional(),
    /** RFC 4180 CSV 文本（含表头行） */
    csvText: z.string().max(MAX_REFERENCE_TEXT_BYTES).optional(),
    /** 条目未标注平台时使用的兜底平台风味 */
    defaultPlatform: referencePlatformSchema.default('other'),
  })
  .superRefine((value, ctx) => {
    if (value.format === 'json') {
      if (!value.items || value.items.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['items'],
          message: 'JSON 书单格式必须提供至少 1 条条目',
        });
      }
      return;
    }
    if ((value.csvText ?? '').trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['csvText'],
        message: 'CSV 书单格式必须提供非空的 csvText',
      });
    }
  })
  .describe('批量导入市场书单请求（JSON / CSV）');

export type ImportReferenceCatalogInput = z.infer<typeof importReferenceCatalogSchema>;
export type ImportReferenceCatalogInputPayload = z.input<typeof importReferenceCatalogSchema>;

/** `POST /api/v1/library/books/import-catalog` 响应。 */
export const importReferenceCatalogResponseSchema = z
  .strictObject({
    importedCount: nonNegativeIntSchema,
    items: z.array(referenceBookSummarySchema),
  })
  .describe('批量导入市场书单响应');

export type ImportReferenceCatalogResponse = z.infer<typeof importReferenceCatalogResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                              列表查询与响应                                  */
/* -------------------------------------------------------------------------- */

/** 空字符串 / null 查询参数视为「未传」（Fastify 会把 `?q=` 解析为空串）。 */
function emptyToUndefined<S extends z.ZodType>(schema: S) {
  return z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? undefined : value),
    schema,
  );
}

/** 查询串布尔值：兼容 URL 的 `'true' / 'false'`，输出仍为契约中的 `boolean`。 */
const optionalQueryBoolean = emptyToUndefined(
  z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .optional(),
);

/** 分页参数（`coerce` 兼容 URL 查询串）。 */
const pageSchema = emptyToUndefined(z.coerce.number().int().min(1).default(PAGINATION.defaultPage));

const pageSizeSchema = emptyToUndefined(
  z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGINATION.maxPageSize)
    .default(PAGINATION.defaultPageSize),
);

/** `GET /api/v1/library/books` 查询串（平台 / 题材 / 关键字 / 是否已拆书 + 分页）。 */
export const referenceBookListQuerySchema = z
  .strictObject({
    platform: emptyToUndefined(referencePlatformSchema.optional()),
    genre: emptyToUndefined(z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).optional()),
    /** 书名 / 作者 / 标签 / 简介关键字（服务端做大小写不敏感模糊匹配） */
    q: emptyToUndefined(z.string().trim().max(120).optional()),
    hasBlueprint: optionalQueryBoolean,
    page: pageSchema,
    pageSize: pageSizeSchema,
  })
  .describe('参考书库列表查询');

export type ReferenceBookListQuery = z.infer<typeof referenceBookListQuerySchema>;
export type ReferenceBookListQueryPayload = z.input<typeof referenceBookListQuerySchema>;

/** `GET /api/v1/library/books` 响应（更新时间倒序）。 */
export const referenceBookListResponseSchema = z
  .strictObject({
    items: z.array(referenceBookSummarySchema),
    total: nonNegativeIntSchema,
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .describe('参考书库列表响应');

export type ReferenceBookListResponse = z.infer<typeof referenceBookListResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                                  AI 拆书                                    */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/v1/library/books/:refBookId/deconstruct` 请求体。
 *
 * 全部字段可选：默认取前 3 章（`DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS`）
 * 与 `showrunner` 角色执行拆书。
 */
export const deconstructReferenceBookSchema = z
  .strictObject({
    /** 覆盖生成的蓝图标题（省略时取参考书书名 + 拆书后缀） */
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH).optional(),
    /** 覆盖执行拆书的写书角色（默认 `showrunner`） */
    role: agentRoleSchema.optional(),
    /** 指定样章索引（从 0 开始，去重后最多 5 项；省略时自动取前 N 章） */
    chapterIndices: z
      .array(nonNegativeIntSchema)
      .max(MAX_REFERENCE_DECONSTRUCT_CHAPTERS)
      .refine((value) => new Set(value).size === value.length, {
        message: '章节索引不允许重复',
      })
      .optional(),
    /** 本次拆书的额外关注点（如「重点分析章末钩子」） */
    focusNote: z.string().trim().max(REFERENCE_FOCUS_NOTE_MAX_LENGTH).optional(),
  })
  .describe('AI 拆书请求');

export type DeconstructReferenceBookInput = z.infer<typeof deconstructReferenceBookSchema>;
export type DeconstructReferenceBookInputPayload = z.input<typeof deconstructReferenceBookSchema>;

/** AI 拆书默认取样章数（服务端 / 前端共用）。 */
export const REFERENCE_DECONSTRUCT_DEFAULT_CHAPTERS = DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS;

/* -------------------------------------------------------------------------- */
/*                                 蓝图编辑                                    */
/* -------------------------------------------------------------------------- */

/** `PATCH /api/v1/library/blueprints/:blueprintId` 请求体（至少提供一个待更新字段）。 */
export const updateReferenceBlueprintSchema = z
  .strictObject({
    title: trimmedText(REFERENCE_TITLE_MAX_LENGTH).optional(),
    platformFlavor: referencePlatformSchema.optional(),
    genre: z.string().trim().max(REFERENCE_GENRE_MAX_LENGTH).optional(),
    summary: z.string().trim().max(REFERENCE_BLUEPRINT_SUMMARY_MAX_LENGTH).optional(),
    /** 整套蓝图结构覆盖（人工精调后整体提交） */
    blueprint: referenceBlueprintDataSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: '至少需要提供一个待更新字段',
  })
  .describe('更新拆书蓝图请求');

export type UpdateReferenceBlueprintInput = z.infer<typeof updateReferenceBlueprintSchema>;
export type UpdateReferenceBlueprintInputPayload = z.input<typeof updateReferenceBlueprintSchema>;

/** `GET /api/v1/library/blueprints` 查询串（平台风味 / 来源参考书 / 关键字 + 分页）。 */
export const referenceBlueprintListQuerySchema = z
  .strictObject({
    platformFlavor: emptyToUndefined(referencePlatformSchema.optional()),
    referenceBookId: emptyToUndefined(uuidSchema.optional()),
    q: emptyToUndefined(z.string().trim().max(120).optional()),
    page: pageSchema,
    pageSize: pageSizeSchema,
  })
  .describe('拆书蓝图库列表查询');

export type ReferenceBlueprintListQuery = z.infer<typeof referenceBlueprintListQuerySchema>;
export type ReferenceBlueprintListQueryPayload = z.input<typeof referenceBlueprintListQuerySchema>;

/** `GET /api/v1/library/blueprints` 响应（更新时间倒序）。 */
export const referenceBlueprintListResponseSchema = z
  .strictObject({
    items: z.array(referenceBlueprintDtoSchema),
    total: nonNegativeIntSchema,
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .describe('拆书蓝图库列表响应');

export type ReferenceBlueprintListResponse = z.infer<typeof referenceBlueprintListResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                              作品 ↔ 蓝图绑定                                 */
/* -------------------------------------------------------------------------- */

/** `GET /api/v1/books/:bookId/reference-blueprint` 响应。 */
export const bookReferenceBindingResponseSchema = z
  .strictObject({
    bookId: uuidSchema,
    /** 未绑定任何蓝图时为 `null` */
    blueprint: referenceBlueprintDtoSchema.nullable(),
  })
  .describe('作品绑定的参考风格蓝图响应');

export type BookReferenceBindingResponse = z.infer<typeof bookReferenceBindingResponseSchema>;

/** `PUT /api/v1/books/:bookId/reference-blueprint` 请求体（`null` 表示解绑）。 */
export const updateBookReferenceBindingSchema = z
  .strictObject({
    blueprintId: uuidSchema.nullable(),
  })
  .describe('绑定 / 解绑作品参考风格蓝图请求');

export type UpdateBookReferenceBindingInput = z.infer<typeof updateBookReferenceBindingSchema>;
export type UpdateBookReferenceBindingInputPayload = z.input<typeof updateBookReferenceBindingSchema>;
