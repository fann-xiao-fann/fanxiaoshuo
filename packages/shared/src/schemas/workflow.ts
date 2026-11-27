import { z } from 'zod';
import {
  DEFAULT_MAX_CONTEXT_TOKENS,
  MAX_AI_INSTRUCTION_LENGTH,
  MAX_MAX_CONTEXT_TOKENS,
  MIN_MAX_CONTEXT_TOKENS,
} from '../constants/book-bible.js';
import { PAGINATION } from '../constants/runtime.js';
import {
  DEFAULT_WORKFLOW_MAX_COST_USD,
  DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS,
  DEFAULT_WORKFLOW_MIN_PASS_SCORE,
  DEFAULT_WORKFLOW_SEGMENT_COUNT,
  MAX_WORKFLOW_CHAPTERS_PER_RUN,
  MAX_WORKFLOW_MAX_COST_USD,
  MAX_WORKFLOW_REWORK_ROUNDS,
  MAX_WORKFLOW_SEGMENT_COUNT,
  MIN_WORKFLOW_MAX_COST_USD,
  MIN_WORKFLOW_SEGMENT_COUNT,
  workflowEventTypeSchema,
  workflowModeSchema,
  workflowPauseReasonSchema,
  workflowRunStatusSchema,
  workflowStepStageSchema,
  workflowStepStatusSchema,
  workflowTemplateSchema,
} from '../constants/workflows.js';
import { apiErrorCodeSchema } from '../errors.js';
import { referencePlatformSchema } from './library.js';
import {
  isoDateTimeSchema,
  nonNegativeIntSchema,
  tokenCountSchema,
  usdAmountSchema,
  uuidSchema,
} from './primitives.js';

/* -------------------------------------------------------------------------- */
/*                            创建批次请求（目标章节）                          */
/* -------------------------------------------------------------------------- */

/** 自动新建章节的标题前缀长度上限。 */
const MAX_CHAPTER_TITLE_PREFIX_LENGTH = 60;

/**
 * 自动新建章节配置（`chapterIds` 的互斥替代方案）。
 * `volumeId` 为 `null` 时由服务端落到默认分卷。
 */
export const autoCreateChaptersConfigSchema = z
  .strictObject({
    /** 目标分卷 ID；`null` 表示使用本书默认分卷 */
    volumeId: uuidSchema.nullable().default(null),
    /** 自动新建章节数量 */
    count: z.number().int().min(1).max(MAX_WORKFLOW_CHAPTERS_PER_RUN),
    /** 章节标题前缀（服务端拼接序号，如 `第1章`） */
    titlePrefix: z.string().trim().max(MAX_CHAPTER_TITLE_PREFIX_LENGTH).default('第'),
  })
  .describe('批量任务自动新建章节配置');

export type AutoCreateChaptersConfig = z.infer<typeof autoCreateChaptersConfigSchema>;
export type AutoCreateChaptersConfigPayload = z.input<typeof autoCreateChaptersConfigSchema>;

/* -------------------------------------------------------------------------- */
/*                            工作流模板目录 DTO                                */
/* -------------------------------------------------------------------------- */

/** 模板名称 / 卖点 / 说明的展示文本长度上限。 */
const MAX_TEMPLATE_NAME_LENGTH = 60;
const MAX_TEMPLATE_TAGLINE_LENGTH = 120;
const MAX_TEMPLATE_DESCRIPTION_LENGTH = 600;

/**
 * 单套工作流模板的声明式元数据 DTO。
 * 与 `WORKFLOW_TEMPLATE_DEFINITIONS` 字段一一对应，供 `GET /api/v1/workflows/templates` 返回。
 */
export const workflowTemplateDefinitionSchema = z
  .strictObject({
    id: workflowTemplateSchema,
    name: z.string().min(1).max(MAX_TEMPLATE_NAME_LENGTH),
    tagline: z.string().min(1).max(MAX_TEMPLATE_TAGLINE_LENGTH),
    description: z.string().min(1).max(MAX_TEMPLATE_DESCRIPTION_LENGTH),
    /** 是否强制绑定参考拆书蓝图 */
    requiresBlueprint: z.boolean(),
    /** 是否支持 `awaiting_approval` 人工审核门禁 */
    supportsApprovalGate: z.boolean(),
    /** 是否默认开启去 AI 味精修 */
    enablesDeslopByDefault: z.boolean(),
    /** 未显式指定时的默认运行模式 */
    defaultMode: workflowModeSchema,
  })
  .describe('工作流模板声明式元数据');

export type WorkflowTemplateDefinitionDto = z.infer<typeof workflowTemplateDefinitionSchema>;

/** `GET /api/v1/workflows/templates` 响应（内置 5 套模板）。 */
export const workflowTemplatesResponseSchema = z
  .strictObject({
    templates: z.array(workflowTemplateDefinitionSchema),
  })
  .describe('工作流模板目录响应');

export type WorkflowTemplatesResponse = z.infer<typeof workflowTemplatesResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                              结构化章节蓝图                                  */
/* -------------------------------------------------------------------------- */

/** 蓝图长文本字段（目标 / 冲突 / 转折 / 章尾钩子 / 单个节拍）长度上限。 */
const MAX_BLUEPRINT_TEXT_LENGTH = 600;

/** 蓝图列表项（伏笔 / 人物状态）单条长度上限。 */
const MAX_BLUEPRINT_LIST_ITEM_LENGTH = 300;

/** 每章叙事节拍数量上限。 */
const MAX_BLUEPRINT_SCENE_BEATS = 6;

/** 每章伏笔钩子数量上限。 */
const MAX_BLUEPRINT_FORESHADOWING_HOOKS = 8;

/** 每章人物状态条目数量上限。 */
const MAX_BLUEPRINT_CHARACTER_STATES = 10;

/**
 * 结构化章节蓝图（`blueprint_hitl` 人工审核对象 / `deconstruct_imitate` 分拍骨架）。
 * 落盘 `workflow_steps.blueprint_json`，作者可在线编辑后放行成文。
 */
export const chapterBlueprintSchema = z
  .strictObject({
    /** 本章核心目标（一句话告清「这一章要完成什么」） */
    chapterGoal: z.string().trim().max(MAX_BLUEPRINT_TEXT_LENGTH).default(''),
    /** 叙事节拍（按阅读顺序串行推进，至少 1 拍、最多 6 拍） */
    sceneBeats: z
      .array(z.string().trim().max(MAX_BLUEPRINT_TEXT_LENGTH))
      .min(1)
      .max(MAX_BLUEPRINT_SCENE_BEATS),
    /** 核心冲突 */
    coreConflict: z.string().trim().max(MAX_BLUEPRINT_TEXT_LENGTH).default(''),
    /** 关键转折点 */
    turningPoint: z.string().trim().max(MAX_BLUEPRINT_TEXT_LENGTH).default(''),
    /** 需要埋设 / 回收的伏笔钩子 */
    foreshadowingHooks: z
      .array(z.string().trim().max(MAX_BLUEPRINT_LIST_ITEM_LENGTH))
      .max(MAX_BLUEPRINT_FORESHADOWING_HOOKS)
      .default([]),
    /** 本章人物状态（位置 / 伤势 / 心态 / 关系变化） */
    characterStates: z
      .array(z.string().trim().max(MAX_BLUEPRINT_LIST_ITEM_LENGTH))
      .max(MAX_BLUEPRINT_CHARACTER_STATES)
      .default([]),
    /** 章尾钩子（必须能自然衔接下一章） */
    endingHook: z.string().trim().max(MAX_BLUEPRINT_TEXT_LENGTH).default(''),
  })
  .describe('结构化章节蓝图');

export type ChapterBlueprint = z.infer<typeof chapterBlueprintSchema>;
export type ChapterBlueprintPayload = z.input<typeof chapterBlueprintSchema>;

/* -------------------------------------------------------------------------- */
/*                              去 AI 味对比报告                                */
/* -------------------------------------------------------------------------- */

/** 报告里单条命中套话的长度上限。 */
const MAX_DESLOP_CLICHE_LENGTH = 120;

/** 报告里展示的命中套话条数上限。 */
const MAX_DESLOP_MATCHED_CLICHES = 30;

/**
 * 单章去 AI 味对比报告（落盘 `workflow_steps.deslop_report_json`）。
 * 由 `scanAiCliches` 精修前后两次扫描结果直接投影，便于前端展示降幅与洁净度变化。
 */
export const workflowDeslopReportSchema = z
  .strictObject({
    /** 是否真正执行了定向精修（仅扫描未改写时为 false） */
    applied: z.boolean(),
    /** 精修前 AI 腔命中总次数 */
    beforeClicheCount: nonNegativeIntSchema,
    /** 精修后 AI 腔命中总次数 */
    afterClicheCount: nonNegativeIntSchema,
    /** 精修后仍残留 / 已处理的高频套话清单 */
    matchedCliches: z
      .array(z.string().max(MAX_DESLOP_CLICHE_LENGTH))
      .max(MAX_DESLOP_MATCHED_CLICHES)
      .default([]),
    /** 精修前洁净度评分（0–100） */
    scoreBefore: z.number().int().min(0).max(100),
    /** 精修后洁净度评分（0–100） */
    scoreAfter: z.number().int().min(0).max(100),
  })
  .describe('单章去 AI 味前后对比报告');

export type WorkflowDeslopReport = z.infer<typeof workflowDeslopReportSchema>;
export type WorkflowDeslopReportPayload = z.input<typeof workflowDeslopReportSchema>;

/* -------------------------------------------------------------------------- */
/*                         五维深度审校报告（deep_audit）                         */
/* -------------------------------------------------------------------------- */

/** 审校摘要长度上限（与 `llm_usage_logs.summary` 同口径）。 */
const MAX_AUDIT_SUMMARY_LENGTH = 2_000;

/** 单条审校问题文本长度上限。 */
const MAX_AUDIT_ISSUE_LENGTH = 500;

/** 单章五维审校问题清单条数上限（防模型刷屏）。 */
const MAX_AUDIT_ISSUES_COUNT = 30;

/** 五维评分（每维 0–100 整数，与 `criticScore` 同口径）。 */
export const workflowAuditDimensionsSchema = z
  .strictObject({
    /** 设定一致性（人物、势力、世界观与前文是否矛盾） */
    consistency: z.number().int().min(0).max(100),
    /** 叙事节奏（松紧、推进速度与信息密度） */
    pacing: z.number().int().min(0).max(100),
    /** 人物口吻（角色台词与行为是否符合人设） */
    characterVoice: z.number().int().min(0).max(100),
    /** 钩子张力（章末悬念与追读动力） */
    hookStrength: z.number().int().min(0).max(100),
    /** 文笔质感（用词、句式与画面感） */
    proseQuality: z.number().int().min(0).max(100),
  })
  .describe('单章五维审校得分');

export type WorkflowAuditDimensions = z.infer<typeof workflowAuditDimensionsSchema>;
export type WorkflowAuditDimensionsPayload = z.input<typeof workflowAuditDimensionsSchema>;

/** 五维审校维度中文展示名（前端评分卡与服务端日志共用）。 */
export const WORKFLOW_AUDIT_DIMENSION_LABELS = {
  consistency: '设定一致性',
  pacing: '叙事节奏',
  characterVoice: '人物口吻',
  hookStrength: '钩子张力',
  proseQuality: '文笔质感',
} as const satisfies Record<keyof WorkflowAuditDimensions, string>;

/**
 * 单章五维深度审校报告（落盘 `workflow_steps.audit_report_json`）。
 * 仅 `deep_audit` 模板产出；旧批次 / 其它模板为 `null`（100% 向后兼容）。
 */
export const workflowAuditReportSchema = z
  .strictObject({
    /** 综合得分（0–100） */
    overallScore: z.number().int().min(0).max(100),
    /** 是否达到及格线 */
    passed: z.boolean(),
    /** 五个维度的分项得分 */
    dimensions: workflowAuditDimensionsSchema,
    /** 审校总评摘要 */
    summary: z.string().max(MAX_AUDIT_SUMMARY_LENGTH).default(''),
    /** 待修复问题清单 */
    issues: z
      .array(z.string().max(MAX_AUDIT_ISSUE_LENGTH))
      .max(MAX_AUDIT_ISSUES_COUNT)
      .default([]),
    /** 本次记忆管家写入 / 更新的账本条目数 */
    ledgerUpdatesCount: nonNegativeIntSchema.default(0),
  })
  .describe('单章五维深度审校报告');

export type WorkflowAuditReport = z.infer<typeof workflowAuditReportSchema>;
export type WorkflowAuditReportPayload = z.input<typeof workflowAuditReportSchema>;

/* -------------------------------------------------------------------------- */
/*                                批次配置快照                                 */
/* -------------------------------------------------------------------------- */

/**
 * 批次配置快照（落盘 `workflow_runs.config_json`，Worker 与前端均以此为准）。
 * 创建批次时内联展开到请求体，续跑时不可变更（仅允许上调 `maxCostUsd`）。
 */
export const workflowRunConfigSchema = z
  .strictObject({
    /** 是否启用 `critic` 审稿质检 */
    enableCritic: z.boolean().default(true),
    /** 审稿及格分（0–100），低于该分触发返工 */
    minPassScore: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(DEFAULT_WORKFLOW_MIN_PASS_SCORE),
    /** 最大返工轮数（0 表示审稿不通过也不返工） */
    maxReworkRounds: z
      .number()
      .int()
      .min(0)
      .max(MAX_WORKFLOW_REWORK_ROUNDS)
      .default(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS),
    /** 是否启用 `lorekeeper` 摘要提炼（供后续章节召回） */
    enableSummary: z.boolean().default(true),
    /** 单章目标字数；未传则由角色配置或默认值兜底 */
    targetWords: z.number().int().min(100).max(10_000).optional(),
    /** 单次上下文 Token 预算 */
    maxContextTokens: z
      .number()
      .int()
      .min(MIN_MAX_CONTEXT_TOKENS)
      .max(MAX_MAX_CONTEXT_TOKENS)
      .default(DEFAULT_MAX_CONTEXT_TOKENS),
    /** 全书通用的额外写作指令（可空） */
    instruction: z.string().trim().max(MAX_AI_INSTRUCTION_LENGTH).default(''),
    /** 工作流模板（未传默认 `standard`，Change 4 既有调用零改动兼容） */
    template: workflowTemplateSchema.default('standard'),
    /** 绑定参考拆书蓝图 ID（`deconstruct_imitate` 必填；`null` 表示回退书籍绑定） */
    referenceBlueprintId: uuidSchema.nullable().default(null),
    /** 平台风味偏好（`viral_deslop` 节奏指令来源；`null` 表示回退蓝图或默认番茄） */
    platformFlavor: referencePlatformSchema.nullable().default(null),
    /** 是否开启去 AI 味精修（`viral_deslop` 默认开启） */
    enableDeslop: z.boolean().default(false),
    /** 叙事节拍数（`deconstruct_imitate` 分段起草拍数，2–4） */
    segmentCount: z
      .number()
      .int()
      .min(MIN_WORKFLOW_SEGMENT_COUNT)
      .max(MAX_WORKFLOW_SEGMENT_COUNT)
      .default(DEFAULT_WORKFLOW_SEGMENT_COUNT),
  })
  .describe('批量任务配置快照');

export type WorkflowRunConfig = z.infer<typeof workflowRunConfigSchema>;
export type WorkflowRunConfigPayload = z.input<typeof workflowRunConfigSchema>;

/* -------------------------------------------------------------------------- */
/*                              创建 / 续跑请求                                */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/v1/workflows/runs` 请求体。
 * 目标章节二选一：`chapterIds`（已有章节）或 `autoCreateChapters`（自动新建）。
 */
export const createWorkflowRunSchema = z
  .strictObject({
    bookId: uuidSchema,
    mode: workflowModeSchema,
    /** 目标章节 ID（按阅读顺序执行，禁止重复） */
    chapterIds: z
      .array(uuidSchema)
      .min(1)
      .max(MAX_WORKFLOW_CHAPTERS_PER_RUN)
      .optional(),
    /** 自动新建章节配置（与 `chapterIds` 互斥） */
    autoCreateChapters: autoCreateChaptersConfigSchema.optional(),
    /** 预算上限（USD，`null` 表示不限制） */
    maxCostUsd: z
      .number()
      .min(MIN_WORKFLOW_MAX_COST_USD)
      .max(MAX_WORKFLOW_MAX_COST_USD)
      .nullable()
      .default(DEFAULT_WORKFLOW_MAX_COST_USD),
    ...workflowRunConfigSchema.shape,
  })
  .superRefine((value, ctx) => {
    const hasChapterIds = value.chapterIds !== undefined && value.chapterIds.length > 0;
    const hasAutoCreate = value.autoCreateChapters !== undefined;

    if (hasChapterIds === hasAutoCreate) {
      ctx.addIssue({
        code: 'custom',
        message: 'chapterIds 与 autoCreateChapters 必须且只能提供一个',
        path: hasChapterIds ? ['autoCreateChapters'] : ['chapterIds'],
      });
      return;
    }

    if (value.chapterIds !== undefined) {
      const seen = new Set<string>();
      for (const [index, chapterId] of value.chapterIds.entries()) {
        if (seen.has(chapterId)) {
          ctx.addIssue({
            code: 'custom',
            message: 'chapterIds 不允许包含重复章节',
            path: ['chapterIds', index],
          });
        }
        seen.add(chapterId);
      }
    }
  })
  .describe('创建批量流水线任务请求');

export type CreateWorkflowRunInput = z.infer<typeof createWorkflowRunSchema>;
export type CreateWorkflowRunInputPayload = z.input<typeof createWorkflowRunSchema>;

/**
 * `PATCH /api/v1/workflows/runs/:runId/steps/:stepId/blueprint` 请求体。
 * 仅允许在 `awaiting_approval` / `paused` 状态下在线修改章节蓝图。
 */
export const updateWorkflowStepBlueprintSchema = z
  .strictObject({
    blueprint: chapterBlueprintSchema,
  })
  .describe('在线更新章节蓝图请求');

export type UpdateWorkflowStepBlueprintInput = z.infer<typeof updateWorkflowStepBlueprintSchema>;
export type UpdateWorkflowStepBlueprintInputPayload = z.input<
  typeof updateWorkflowStepBlueprintSchema
>;

/**
 * `POST /api/v1/workflows/runs/:runId/approve` 请求体（可选上调预算上限）。
 * 批准后服务端将批次重新入队，进入 `blueprint_hitl` 第二阶段成文。
 */
export const approveWorkflowRunSchema = z
  .strictObject({
    /** 新的预算上限（USD）；`null` 表示解除上限，未传则保持原值 */
    maxCostUsd: z
      .number()
      .min(MIN_WORKFLOW_MAX_COST_USD)
      .max(MAX_WORKFLOW_MAX_COST_USD)
      .nullable()
      .optional(),
  })
  .describe('批准蓝图并放行成文请求（可上调预算上限）');

export type ApproveWorkflowRunInput = z.infer<typeof approveWorkflowRunSchema>;
export type ApproveWorkflowRunInputPayload = z.input<typeof approveWorkflowRunSchema>;

/** `POST /api/v1/workflows/runs/:runId/resume` 请求体（可选上调预算上限）。 */
export const resumeWorkflowRunSchema = z
  .strictObject({
    /** 新的预算上限（USD）；`null` 表示解除上限，未传则保持原值 */
    maxCostUsd: z
      .number()
      .min(MIN_WORKFLOW_MAX_COST_USD)
      .max(MAX_WORKFLOW_MAX_COST_USD)
      .nullable()
      .optional(),
  })
  .describe('断点续跑请求（可上调预算上限）');

export type ResumeWorkflowRunInput = z.infer<typeof resumeWorkflowRunSchema>;
export type ResumeWorkflowRunInputPayload = z.input<typeof resumeWorkflowRunSchema>;

/* -------------------------------------------------------------------------- */
/*                                 步骤 DTO                                    */
/* -------------------------------------------------------------------------- */

/** 审稿问题清单单条文本长度上限。 */
const MAX_CRITIC_ISSUE_LENGTH = 500;

/** 审稿总结 / 错误摘要长度上限（与 `llm_usage_logs.error_message` 保持一致）。 */
const MAX_SUMMARY_TEXT_LENGTH = 2_000;

/** 章节标题快照长度上限。 */
const MAX_CHAPTER_TITLE_SNAPSHOT_LENGTH = 120;

/** 单章步骤 DTO（批次详情的有序步骤时间线）。 */
export const workflowStepDtoSchema = z
  .strictObject({
    id: uuidSchema,
    runId: uuidSchema,
    chapterId: uuidSchema,
    /** 0-based 顺序序号（批次内按阅读顺序串行执行） */
    stepIndex: nonNegativeIntSchema,
    /** 入队时的章节标题快照（章节改名后仍可读） */
    chapterTitleSnapshot: z.string().min(1).max(MAX_CHAPTER_TITLE_SNAPSHOT_LENGTH),
    status: workflowStepStatusSchema,
    stage: workflowStepStageSchema,
    /** 已执行的返工轮数 */
    reworkCount: nonNegativeIntSchema,
    /** 最近一次审稿得分（0–100，未审稿为 null） */
    criticScore: z.number().int().min(0).max(100).nullable(),
    criticPassed: z.boolean().nullable(),
    criticSummary: z.string().max(MAX_SUMMARY_TEXT_LENGTH).nullable(),
    criticIssues: z.array(z.string().max(MAX_CRITIC_ISSUE_LENGTH)),
    /** 本章结构化蓝图（未规划 / 旧批次为 null） */
    blueprint: chapterBlueprintSchema.nullable().default(null),
    /** 本章去 AI 味对比报告（未执行去味 / 旧批次为 null） */
    deslopReport: workflowDeslopReportSchema.nullable().default(null),
    /** 本章五维深度审校报告（仅 `deep_audit` 产出；旧批次为 null） */
    auditReport: workflowAuditReportSchema.nullable().default(null),
    outputWordCount: nonNegativeIntSchema,
    inputTokens: tokenCountSchema,
    outputTokens: tokenCountSchema,
    estimatedCostUsd: usdAmountSchema,
    /** 写回正文前留底的 `source: 'ai'` 快照 ID（未写入为 null） */
    backupRevisionId: uuidSchema.nullable(),
    errorCode: apiErrorCodeSchema.nullable(),
    /** 已脱敏错误摘要，禁止包含明文 Key */
    errorMessage: z.string().max(MAX_SUMMARY_TEXT_LENGTH).nullable(),
    startedAt: isoDateTimeSchema.nullable(),
    finishedAt: isoDateTimeSchema.nullable(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .describe('批量流水线单章步骤 DTO');

export type WorkflowStepDto = z.infer<typeof workflowStepDtoSchema>;

/* -------------------------------------------------------------------------- */
/*                              批次摘要 / 详情                                */
/* -------------------------------------------------------------------------- */

/** 书籍标题快照长度上限（与 `books.title` 契约保持一致）。 */
const MAX_BOOK_TITLE_LENGTH = 200;

/** 批次摘要 DTO（列表项与详情公共字段）。 */
export const workflowRunSummaryDtoSchema = z
  .strictObject({
    id: uuidSchema,
    bookId: uuidSchema,
    bookTitle: z.string().min(1).max(MAX_BOOK_TITLE_LENGTH),
    mode: workflowModeSchema,
    status: workflowRunStatusSchema,
    /** 创建时冻结的配置快照 */
    config: workflowRunConfigSchema,
    /** 工作流模板（旧批次 / 未传时为 `standard`） */
    template: workflowTemplateSchema.default('standard'),
    /** 蓝图是否已由人工批准放行（`blueprint_hitl` Phase B 门禁） */
    blueprintApproved: z.boolean().default(false),
    /** 蓝图批准时间（未批准为 null） */
    approvedAt: isoDateTimeSchema.nullable().default(null),
    totalSteps: nonNegativeIntSchema,
    completedSteps: nonNegativeIntSchema,
    failedSteps: nonNegativeIntSchema,
    /** 预算上限（USD，`null` 表示不限） */
    maxCostUsd: usdAmountSchema.nullable(),
    spentCostUsd: usdAmountSchema,
    totalInputTokens: tokenCountSchema,
    totalOutputTokens: tokenCountSchema,
    pauseRequested: z.boolean(),
    cancelRequested: z.boolean(),
    pauseReason: workflowPauseReasonSchema.nullable(),
    errorCode: apiErrorCodeSchema.nullable(),
    errorMessage: z.string().max(MAX_SUMMARY_TEXT_LENGTH).nullable(),
    startedAt: isoDateTimeSchema.nullable(),
    finishedAt: isoDateTimeSchema.nullable(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
  })
  .describe('批量流水线批次摘要 DTO');

export type WorkflowRunSummaryDto = z.infer<typeof workflowRunSummaryDtoSchema>;

/** 批次详情 DTO：摘要 + 按 `stepIndex` 升序的步骤列表。 */
export const workflowRunDetailDtoSchema = z
  .strictObject({
    ...workflowRunSummaryDtoSchema.shape,
    steps: z.array(workflowStepDtoSchema),
  })
  .describe('批量流水线批次详情 DTO（含有序步骤）');

export type WorkflowRunDetailDto = z.infer<typeof workflowRunDetailDtoSchema>;

/* -------------------------------------------------------------------------- */
/*                              列表查询与响应                                 */
/* -------------------------------------------------------------------------- */

/** 空字符串 / null 查询参数视为「未传」（Fastify 会把 `?status=` 解析为空串）。 */
function emptyToUndefined<S extends z.ZodType>(schema: S) {
  return z.preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    schema,
  );
}

/** `GET /api/v1/workflows/runs` 查询串（分页 + 书籍 / 状态筛选）。 */
export const workflowRunListQuerySchema = z
  .strictObject({
    bookId: emptyToUndefined(uuidSchema.optional()),
    status: emptyToUndefined(workflowRunStatusSchema.optional()),
    template: emptyToUndefined(workflowTemplateSchema.optional()),
    page: emptyToUndefined(
      z.coerce.number().int().min(1).default(PAGINATION.defaultPage),
    ),
    pageSize: emptyToUndefined(
      z.coerce
        .number()
        .int()
        .min(1)
        .max(PAGINATION.maxPageSize)
        .default(PAGINATION.defaultPageSize),
    ),
  })
  .describe('批量流水线批次分页查询');

export type WorkflowRunListQuery = z.infer<typeof workflowRunListQuerySchema>;
export type WorkflowRunListQueryPayload = z.input<typeof workflowRunListQuerySchema>;

/** `GET /api/v1/workflows/runs` 响应（创建时间倒序）。 */
export const workflowRunListResponseSchema = z
  .strictObject({
    items: z.array(workflowRunSummaryDtoSchema),
    total: nonNegativeIntSchema,
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .describe('批量流水线批次列表响应');

export type WorkflowRunListResponse = z.infer<typeof workflowRunListResponseSchema>;

/* -------------------------------------------------------------------------- */
/*                              队列任务与事件                                  */
/* -------------------------------------------------------------------------- */

/**
 * BullMQ `novel-workflows` 队列任务负载。
 * 仅承载 `runId`，全部业务配置与进度以 PostgreSQL 为唯一真相来源。
 */
export const workflowJobPayloadSchema = z
  .strictObject({
    runId: uuidSchema,
  })
  .describe('批量流水线队列任务负载');

export type WorkflowJobPayload = z.infer<typeof workflowJobPayloadSchema>;

/**
 * 批次事件（Worker 发布到 `REDIS_CHANNELS.workflowEvents` → Fastify SSE 转发给前端）。
 * 批次级事件仅填公共字段，步骤级事件（`workflow.step_updated`）额外填充 `step*` 字段。
 */
export const workflowEventSchema = z
  .strictObject({
    type: workflowEventTypeSchema,
    runId: uuidSchema,
    bookId: uuidSchema,
    status: workflowRunStatusSchema,
    timestamp: isoDateTimeSchema,
    totalSteps: nonNegativeIntSchema,
    completedSteps: nonNegativeIntSchema,
    failedSteps: nonNegativeIntSchema,
    spentCostUsd: usdAmountSchema,
    maxCostUsd: usdAmountSchema.nullable(),
    pauseReason: workflowPauseReasonSchema.nullable().default(null),
    /** 以下字段仅 `workflow.step_updated` 事件填充 */
    stepId: uuidSchema.nullable().default(null),
    chapterId: uuidSchema.nullable().default(null),
    stepIndex: nonNegativeIntSchema.nullable().default(null),
    stepStatus: workflowStepStatusSchema.nullable().default(null),
    stepStage: workflowStepStageSchema.nullable().default(null),
    criticScore: z.number().int().min(0).max(100).nullable().default(null),
    errorCode: apiErrorCodeSchema.nullable().default(null),
    errorMessage: z.string().max(MAX_SUMMARY_TEXT_LENGTH).nullable().default(null),
  })
  .describe('批量流水线进度事件（Redis Pub/Sub + SSE）');

export type WorkflowEvent = z.infer<typeof workflowEventSchema>;
export type WorkflowEventPayload = z.input<typeof workflowEventSchema>;
