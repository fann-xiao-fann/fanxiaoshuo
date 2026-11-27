import type {
  BookOutlineRow,
  BookRow,
  ChapterRevisionRow,
  ChapterRow,
  ChapterSummaryRow,
  KnowledgeCardRow,
  ReferenceBlueprintRow,
  ReferenceBookRow,
  ReferenceChapterRow,
  StoryLedgerEntryRow,
  ToolboxRunRow,
  VolumeRow,
  WorkflowRunRow,
  WorkflowStepRow,
} from '../db/schema.js';
import { parseBookStatus, parseChapterStatus, parseRevisionSource } from '../domain/books.js';
import {
  agentRoleSchema,
  apiErrorCodeSchema,
  chapterSummarySourceSchema,
  knowledgeCardCategorySchema,
  referenceBlueprintDataSchema,
  referenceBookMetricsSchema,
  referencePlatformSchema,
  referenceSourceTypeSchema,
  toolboxInputsSchema,
  toolboxOutputSchema,
  toolboxRunStatusSchema,
  toolboxToolIdSchema,
  chapterBlueprintSchema,
  storyLedgerEntryTypeSchema,
  storyLedgerSourceSchema,
  storyLedgerStatusSchema,
  workflowAuditReportSchema,
  workflowDeslopReportSchema,
  workflowModeSchema,
  workflowPauseReasonSchema,
  workflowRunConfigSchema,
  workflowRunStatusSchema,
  workflowStepStageSchema,
  workflowStepStatusSchema,
  workflowTemplateSchema,
  type ChapterSummarySource,
  type KnowledgeCardCategory,
  type ReferenceBlueprintData,
  type WorkflowMode,
  type WorkflowRunConfig,
} from '@fanxiaoshuo/shared';
import type {
  BookOutlineRecord,
  BookRecord,
  ChapterMetaRecord,
  ChapterRecord,
  ChapterRevisionRecord,
  ChapterSummaryRecord,
  KnowledgeCardRecord,
  ReferenceBlueprintRecord,
  ReferenceBookRecord,
  ReferenceChapterMetaRecord,
  ReferenceChapterRecord,
  StoryLedgerEntryRecord,
  ToolboxRunRecord,
  VolumeRecord,
  WorkflowRunRecord,
  WorkflowStepRecord,
} from '../repositories/types.js';

/**
 * PostgreSQL 行 → 领域记录映射（唯一入口）。
 *
 * 集中在 `mapping/rows.ts`，避免各仓储互相 import 造成循环依赖；
 * `status` / `source` 等 text 列统一经领域函数兜底解析。
 */

export function mapBookRow(row: BookRow): BookRecord {
  return {
    id: row.id,
    title: row.title,
    authorPenName: row.authorPenName,
    genre: row.genre,
    status: parseBookStatus(row.status),
    synopsis: row.synopsis,
    targetChapterWords: row.targetChapterWords,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapVolumeRow(row: VolumeRow): VolumeRecord {
  return {
    id: row.id,
    bookId: row.bookId,
    title: row.title,
    summary: row.summary,
    sortOrder: row.sortOrder,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapChapterRow(row: ChapterRow): ChapterRecord {
  return {
    id: row.id,
    bookId: row.bookId,
    volumeId: row.volumeId,
    title: row.title,
    sortOrder: row.sortOrder,
    status: parseChapterStatus(row.status),
    contentText: row.contentText,
    contentJson: row.contentJson ?? null,
    wordCount: row.wordCount,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 卷章树 / 回收站查询列（不含正文，保证响应轻量）。 */
export type ChapterMetaRow = Pick<
  ChapterRow,
  | 'id'
  | 'bookId'
  | 'volumeId'
  | 'title'
  | 'sortOrder'
  | 'status'
  | 'wordCount'
  | 'version'
  | 'deletedAt'
  | 'createdAt'
  | 'updatedAt'
>;

/** 剥离正文，卷章树 / 回收站接口专用。 */
export function mapChapterMetaRow(row: ChapterMetaRow): ChapterMetaRecord {
  return {
    id: row.id,
    bookId: row.bookId,
    volumeId: row.volumeId,
    title: row.title,
    sortOrder: row.sortOrder,
    status: parseChapterStatus(row.status),
    wordCount: row.wordCount,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRevisionRow(row: ChapterRevisionRow): ChapterRevisionRecord {
  return {
    id: row.id,
    chapterId: row.chapterId,
    version: row.version,
    source: parseRevisionSource(row.source),
    note: row.note,
    titleSnapshot: row.titleSnapshot,
    contentText: row.contentText,
    contentJson: row.contentJson ?? null,
    wordCount: row.wordCount,
    createdAt: row.createdAt,
  };
}

/* -------------------------------------------------------------------------- */
/*                    Change 3：Book Bible 行 → 领域记录                    */
/* -------------------------------------------------------------------------- */

/** 设定卡分类脏数据兜底（非法值归入 `world`，避免整页 500）。 */
const FALLBACK_CARD_CATEGORY: KnowledgeCardCategory = 'world';

/** 章节摘要来源脏数据兜底（非法值归入 `manual`）。 */
const FALLBACK_SUMMARY_SOURCE: ChapterSummarySource = 'manual';

/** jsonb `string[]` 列容错归一化（丢弃非字符串与空白项）。 */
export function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function mapBookOutlineRow(row: BookOutlineRow): BookOutlineRecord {
  return {
    bookId: row.bookId,
    mainPlot: row.mainPlot,
    worldSetting: row.worldSetting,
    styleGuide: row.styleGuide,
    endingPlan: row.endingPlan,
    updatedAt: row.updatedAt,
  };
}

export function mapKnowledgeCardRow(row: KnowledgeCardRow): KnowledgeCardRecord {
  const parsedCategory = knowledgeCardCategorySchema.safeParse(row.category);
  return {
    id: row.id,
    bookId: row.bookId,
    category: parsedCategory.success ? parsedCategory.data : FALLBACK_CARD_CATEGORY,
    title: row.title,
    summary: row.summary,
    content: row.content,
    aliases: toStringArray(row.aliases),
    tags: toStringArray(row.tags),
    pinned: row.pinned,
    sortOrder: row.sortOrder,
    embedding: row.embedding ?? null,
    embeddingModelRef: row.embeddingModelRef,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapChapterSummaryRow(row: ChapterSummaryRow): ChapterSummaryRecord {
  const parsedSource = chapterSummarySourceSchema.safeParse(row.source);
  return {
    chapterId: row.chapterId,
    bookId: row.bookId,
    outline: row.outline,
    summary: row.summary,
    keyEvents: toStringArray(row.keyEvents),
    charactersPresent: toStringArray(row.charactersPresent),
    source: parsedSource.success ? parsedSource.data : FALLBACK_SUMMARY_SOURCE,
    embedding: row.embedding ?? null,
    embeddingModelRef: row.embeddingModelRef,
    updatedAt: row.updatedAt,
  };
}

/* -------------------------------------------------------------------------- */
/*               Change 4：批量流水线行 → 领域记录（含脏数据兜底）               */
/* -------------------------------------------------------------------------- */

/** 批次配置快照脏数据兜底：非法 `config_json` 退化为全部默认值，避免详情页 500。 */
export function parseWorkflowRunConfig(value: unknown): WorkflowRunConfig {
  const parsed = workflowRunConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : workflowRunConfigSchema.parse({});
}

/** 批次主表行 + 关联 `books.title`（列表 / 详情查询共同列）。 */
export type WorkflowRunRowWithBookTitle = WorkflowRunRow & { readonly bookTitle: string | null };

/** numeric 列（字符串）→ number；脏值归零并保留 6 位小数。 */
export function parseNumeric(value: string | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 可空 numeric 列 → number | null。 */
export function parseNullableNumeric(value: string | null | undefined): number | null {
  return value === null || value === undefined ? null : parseNumeric(value);
}

export function mapWorkflowRunRow(row: WorkflowRunRowWithBookTitle): WorkflowRunRecord {
  const parsedMode = workflowModeSchema.safeParse(row.mode);
  const parsedStatus = workflowRunStatusSchema.safeParse(row.status);
  const parsedTemplate = workflowTemplateSchema.safeParse(row.template);
  const parsedPauseReason =
    row.pauseReason === null ? null : workflowPauseReasonSchema.safeParse(row.pauseReason);

  return {
    id: row.id,
    bookId: row.bookId,
    bookTitle: row.bookTitle ?? '',
    // 非法枚举属于数据损坏：回退到最保守的可用取值，而非整页抛错
    mode: parsedMode.success ? parsedMode.data : FALLBACK_WORKFLOW_MODE,
    status: parsedStatus.success ? parsedStatus.data : 'failed',
    // 历史行（迁移前创建）或缺列脏值统一归一为 `standard`
    template: parsedTemplate.success ? parsedTemplate.data : 'standard',
    config: parseWorkflowRunConfig(row.configJson),
    blueprintApproved: row.blueprintApproved === true,
    approvedAt: row.approvedAt ?? null,
    totalSteps: row.totalSteps,
    completedSteps: row.completedSteps,
    failedSteps: row.failedSteps,
    maxCostUsd: parseNullableNumeric(row.maxCostUsd),
    spentCostUsd: parseNumeric(row.spentCostUsd),
    totalInputTokens: row.totalInputTokens,
    totalOutputTokens: row.totalOutputTokens,
    pauseRequested: row.pauseRequested,
    cancelRequested: row.cancelRequested,
    pauseReason:
      parsedPauseReason !== null && parsedPauseReason.success ? parsedPauseReason.data : null,
    errorCode: parseApiErrorCodeOrNull(row.errorCode),
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapWorkflowStepRow(row: WorkflowStepRow): WorkflowStepRecord {
  const parsedStatus = workflowStepStatusSchema.safeParse(row.status);
  const parsedStage = workflowStepStageSchema.safeParse(row.stage);

  return {
    id: row.id,
    runId: row.runId,
    chapterId: row.chapterId,
    stepIndex: row.stepIndex,
    chapterTitleSnapshot: row.chapterTitleSnapshot,
    status: parsedStatus.success ? parsedStatus.data : 'failed',
    stage: parsedStage.success ? parsedStage.data : 'idle',
    reworkCount: row.reworkCount,
    criticScore: row.criticScore,
    criticPassed: row.criticPassed,
    criticSummary: row.criticSummary,
    criticIssues: toStringArray(row.criticIssuesJson),
    // 旧批次 / 未规划为 null；脏 jsonb 退化为 null，避免详情接口整体 500
    blueprint: parseBlueprintOrNull(row.blueprintJson),
    deslopReport: parseDeslopReportOrNull(row.deslopReportJson),
    auditReport: parseAuditReportOrNull(row.auditReportJson),
    outputWordCount: row.outputWordCount,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    estimatedCostUsd: parseNumeric(row.estimatedCostUsd),
    backupRevisionId: row.backupRevisionId,
    errorCode: parseApiErrorCodeOrNull(row.errorCode),
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 批次模式脏数据兜底（非法值归入最轻量的 `outline_only`）。 */
const FALLBACK_WORKFLOW_MODE: WorkflowMode = 'outline_only';

/** `blueprint_json` → 结构化蓝图；`null` / 脏值统一退化为 `null`。 */
function parseBlueprintOrNull(
  value: unknown,
): WorkflowStepRecord['blueprint'] {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = chapterBlueprintSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `deslop_report_json` → 去 AI 味报告；`null` / 脏值统一退化为 `null`。 */
function parseDeslopReportOrNull(
  value: unknown,
): WorkflowStepRecord['deslopReport'] {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = workflowDeslopReportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `audit_report_json` → 五维深度审校报告；`null` / 脏值统一退化为 `null`。 */
function parseAuditReportOrNull(
  value: unknown,
): WorkflowStepRecord['auditReport'] {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = workflowAuditReportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `error_code` 文本 → 受控错误码（未知值归 null，避免详情接口整体 500）。 */
function parseApiErrorCodeOrNull(value: string | null): WorkflowRunRecord['errorCode'] {
  if (value === null) {
    return null;
  }
  const parsed = apiErrorCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/* -------------------------------------------------------------------------- */
/*                 Change 5：创作工具盒运行历史（toolbox_runs）                 */
/* -------------------------------------------------------------------------- */

/** 工具 ID 脏数据兜底（目录调整后旧历史不因此整页报错）。 */
const FALLBACK_TOOLBOX_TOOL_ID: ToolboxRunRecord['toolId'] = 'book-pitch';

/**
 * `toolbox_runs` 行 → 领域记录。
 *
 * `inputs` / `output` 均经共享契约 Schema 归一；`output_json` 无法解析时回退为 `null`，
 * 使失败留痕记录（本身不带产出）与脏数据表现一致，不影响历史列表渲染。
 */
export function mapToolboxRunRow(row: ToolboxRunRow): ToolboxRunRecord {
  const parsedToolId = toolboxToolIdSchema.safeParse(row.toolId);
  const parsedRole = agentRoleSchema.safeParse(row.role);
  const parsedStatus = toolboxRunStatusSchema.safeParse(row.status);
  const parsedInputs = toolboxInputsSchema.safeParse(row.inputsJson);
  const parsedOutput =
    row.outputJson === null ? null : toolboxOutputSchema.safeParse(row.outputJson);

  return {
    id: row.id,
    toolId: parsedToolId.success ? parsedToolId.data : FALLBACK_TOOLBOX_TOOL_ID,
    bookId: row.bookId,
    role: parsedRole.success ? parsedRole.data : 'showrunner',
    status: parsedStatus.success ? parsedStatus.data : 'failed',
    inputs: parsedInputs.success ? parsedInputs.data : {},
    output: parsedOutput !== null && parsedOutput.success ? parsedOutput.data : null,
    modelRef: row.modelRef,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    estimatedCostUsd: parseNumeric(row.estimatedCostUsd),
    latencyMs: row.latencyMs,
    errorCode: parseApiErrorCodeOrNull(row.errorCode),
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
  };
}

/* -------------------------------------------------------------------------- */
/*        Change 6：参考书库 / 样章 / 拆书蓝图 / 作品 ↔ 蓝图绑定行映射        */
/* -------------------------------------------------------------------------- */

/** 蓝图脏数据兜底（空结构仍通过共享契约校验，避免列表接口整体 500）。 */
const EMPTY_REFERENCE_BLUEPRINT: ReferenceBlueprintData = {
  goldenThreeChapters: {
    openingHook: '',
    chapter1Goal: '',
    chapter2Goal: '',
    chapter3Goal: '',
    pacingCurve: '',
  },
  styleDna: {
    pov: '',
    sentenceRhythm: '',
    dialogueRatio: '',
    emotionalTone: '',
    signatureTechniques: [],
    forbiddenCliches: [],
  },
  conflictPattern: {
    coreLoop: '',
    hookDensity: '',
    payoffStyle: '',
    cliffhangerFormula: '',
  },
  characterArchetypes: [],
  promptDirective: '',
};

/** 标签 JSON 归一（仅保留非空字符串，去重并截断至契约上限）。 */
function parseReferenceTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const tag = entry.trim();
    if (tag.length === 0 || seen.has(tag)) {
      continue;
    }
    seen.add(tag);
    tags.push(tag);
  }
  return tags.slice(0, 20);
}

/** `reference_books` 行 → 领域记录（枚举 / 指标均做脏数据兜底）。 */
export function mapReferenceBookRow(row: ReferenceBookRow): ReferenceBookRecord {
  const parsedPlatform = referencePlatformSchema.safeParse(row.platform);
  const parsedSourceType = referenceSourceTypeSchema.safeParse(row.sourceType);
  const parsedMetrics = referenceBookMetricsSchema.safeParse(row.metricsJson);

  return {
    id: row.id,
    title: row.title,
    author: row.author,
    platform: parsedPlatform.success ? parsedPlatform.data : 'other',
    genre: row.genre,
    tags: parseReferenceTags(row.tagsJson),
    synopsis: row.synopsis,
    sourceType: parsedSourceType.success ? parsedSourceType.data : 'manual_paste',
    metrics: parsedMetrics.success ? parsedMetrics.data : {},
    chapterCount: row.chapterCount,
    totalWordCount: row.totalWordCount,
    hasBlueprint: row.hasBlueprint,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** `reference_chapters` 行 → 领域记录（含正文）。 */
export function mapReferenceChapterRow(row: ReferenceChapterRow): ReferenceChapterRecord {
  return {
    id: row.id,
    referenceBookId: row.referenceBookId,
    chapterIndex: row.chapterIndex,
    title: row.title,
    contentText: row.contentText,
    wordCount: row.wordCount,
    createdAt: row.createdAt,
  };
}

/** `reference_chapters` 行 → 目录项（**剥离正文**，列表与详情不使用大字段）。 */
export function mapReferenceChapterMetaRow(
  row: Omit<ReferenceChapterRow, 'contentText'>,
): ReferenceChapterMetaRecord {
  return {
    id: row.id,
    referenceBookId: row.referenceBookId,
    chapterIndex: row.chapterIndex,
    title: row.title,
    wordCount: row.wordCount,
    createdAt: row.createdAt,
  };
}

/** `reference_blueprints` 行 → 领域记录（`blueprint_json` 归一为契约结构）。 */
export function mapReferenceBlueprintRow(row: ReferenceBlueprintRow): ReferenceBlueprintRecord {
  const parsedPlatform = referencePlatformSchema.safeParse(row.platformFlavor);
  const parsedBlueprint = referenceBlueprintDataSchema.safeParse(row.blueprintJson);

  return {
    id: row.id,
    referenceBookId: row.referenceBookId,
    title: row.title,
    platformFlavor: parsedPlatform.success ? parsedPlatform.data : 'other',
    genre: row.genre,
    summary: row.summary,
    blueprint: parsedBlueprint.success ? parsedBlueprint.data : EMPTY_REFERENCE_BLUEPRINT,
    analyzedChapters: row.analyzedChapters,
    modelRef: row.modelRef,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    estimatedCostUsd: parseNumeric(row.estimatedCostUsd),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* -------------------------------------------------------------------------- */
/*      Change 8：人物状态与伏笔追踪账本行 → 领域记录（脏数据兜底）      */
/* -------------------------------------------------------------------------- */

/**
 * `story_ledger_entries` 行 → 领域记录。
 *
 * `entryType` / `status` / `source` 均为受控枚举列，脏值回退到最保守的可用取值，
 * 避免单条历史脏数据让整个账本面板 500。
 */
export function mapStoryLedgerEntryRow(row: StoryLedgerEntryRow): StoryLedgerEntryRecord {
  const parsedType = storyLedgerEntryTypeSchema.safeParse(row.entryType);
  const parsedStatus = storyLedgerStatusSchema.safeParse(row.status);
  const parsedSource = storyLedgerSourceSchema.safeParse(row.source);

  return {
    id: row.id,
    bookId: row.bookId,
    entryType: parsedType.success ? parsedType.data : 'character_state',
    entityName: row.entityName,
    status: parsedStatus.success ? parsedStatus.data : 'active',
    summary: row.summary,
    evidence: row.evidence,
    lastChapterId: row.lastChapterId,
    lastChapterTitle: row.lastChapterTitle,
    source: parsedSource.success ? parsedSource.data : 'manual',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
