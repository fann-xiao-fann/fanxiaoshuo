import {
  API_ERROR_CODES,
  countNovelWords,
  DEFAULT_TARGET_CHAPTER_WORDS,
  DEFAULT_WORKFLOW_SEGMENT_COUNT,
  MAX_WORKFLOW_SEGMENT_COUNT,
  MIN_WORKFLOW_SEGMENT_COUNT,
  WORKFLOW_AUDIT_DIMENSION_LABELS,
  scanAiCliches,
  USAGE_SCENES,
  type AgentRole,
  type ChapterBlueprint,
  type ReferencePlatform,
  type WorkflowAuditDimensions,
  type WorkflowAuditReport,
  type WorkflowDeslopReport,
  type WorkflowMode,
  type WorkflowRunConfig,
  type WorkflowStepStage,
  type WorkflowTemplate,
} from '@fanxiaoshuo/shared';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import {
  assembleChapterContext,
  type ContextBookInfo,
  type ContextBookOutlineInput,
  type ContextPrevChapterInput,
  type ContextRecentSummaryInput,
  type ContextStoryLedgerInput,
} from '../context/context-assembler.js';
import type { ContextKnowledgeCardInput } from '../context/card-recall.js';
import type { ContextReferenceBlueprintInput } from '../context/reference-blueprint.js';
import { isModelGatewayError, ModelGatewayError } from '../gateway/errors.js';
import type { ModelGateway } from '../gateway/model-gateway.js';
import type { BudgetContext, ResolvedModelConfig } from '../gateway/types.js';
import {
  buildChapterCriticPrompts,
  buildChapterOutlinePrompts,
  buildChapterReworkPrompts,
  parseCriticReview,
  parsePlannedOutline,
  type ParsedCriticReview,
} from '../prompts/batch-workflow.js';
import {
  buildSummaryExtractPrompts,
  parseExtractedSummary,
  type ParsedExtractedSummary,
} from '../prompts/chapter-writer.js';
import {
  buildChapterEditorPrompts,
  buildDeepAuditCriticPrompts,
  buildLedgerReconcilePrompts,
  parseDeepAuditReview,
  parseLedgerReconciliation,
  type ParsedDeepAuditReview,
  type ParsedLedgerUpdate,
} from '../prompts/deep-audit.js';
import {
  buildDeslopPrompts,
  buildPlatformFlavorDirective,
  buildSegmentDraftPrompts,
  buildSegmentRefinePrompts,
  buildStandardSceneBeats,
  buildStructuredBlueprintPrompts,
  formatChapterBlueprintAsOutline,
  parseStructuredBlueprint,
} from '../prompts/workflow-templates.js';

/**
 * 批量写书流水线的「单章 Mastra 工作流」。
 *
 * 固定 3 个 Step：`plan-outline` → `draft-and-review` → `extract-summary`。
 * 每个 Step 内部按运行模式与配置快照短路（未启用的阶段直接透传状态），
 * 从而让「仅拆细纲 / 仅成文 / 全链路生产」共用同一条经过验证的编排。
 *
 * 关键约束：
 * - 所有模型调用 100% 经 `ModelGateway`，每次调用都实时累加并透传 `budgetContext`；
 * - `BudgetExceededError` / `ModelGatewayError` 在 Step 内被捕获后交由运行门面**原样上抛**
 *   （Mastra 会把 Step 抛出的异常序列化为普通 Error，直接依赖它会丢失错误分类），
 *   确保 Worker 能精准识别 `BUDGET_EXCEEDED` 并熔断暂停；
 * - 阶段推进、暂停/取消检查点全部通过 `hooks` 回调交给 Worker 落盘，本模块不接触数据库与队列。
 */

/** Mastra 单章批量工作流固定 ID。 */
export const BATCH_CHAPTER_WORKFLOW_ID = 'fanxiaoshuo-batch-chapter';

/**
 * 单章执行阶段（`blueprint_hitl` 两阶段门禁的驱动信号）：
 * - `full`：常规全链路（默认值，Change 4 既有调用零改动）；
 * - `blueprint_only`：Phase A，只产出结构化蓝图并停在 `blueprint_ready`，绝不发起正文调用；
 * - `draft_from_blueprint`：Phase B，跳过 `showrunner` 重规划，严格按已确认蓝图成文。
 */
export type BatchChapterWorkflowPhase = 'full' | 'blueprint_only' | 'draft_from_blueprint';

/** `viral_deslop` 模板未配置平台风味时的默认风味（番茄节奏）。 */
const DEFAULT_VIRAL_PLATFORM_FLAVOR: ReferencePlatform = 'fanqie';

/** 去 AI 味报告里展示的命中套话条数上限（与共享契约一致）。 */
const MAX_DESLOP_MATCHED_CLICHES = 30;

/* -------------------------------------------------------------------------- */
/*                                业务契约类型                                 */
/* -------------------------------------------------------------------------- */

/** 单个角色在批量流水线中的模型配置（由 Worker 从 `agent_role_bindings` 解析）。 */
export interface WorkflowRoleModelInput {
  readonly config: ResolvedModelConfig;
  readonly temperature?: number;
  readonly maxOutputTokens?: number | null;
}

/** 单章流水线可用的 4 个角色模型（按运行模式按需取用）。 */
export interface BatchChapterWorkflowModels {
  readonly showrunner?: WorkflowRoleModelInput;
  readonly writer?: WorkflowRoleModelInput;
  readonly critic?: WorkflowRoleModelInput;
  readonly lorekeeper?: WorkflowRoleModelInput;
}

/** 批次级预算上下文（`maxCostUsd` 为 null 表示不限制）。 */
export interface BatchChapterWorkflowBudget {
  readonly maxCostUsd: number | null;
  readonly spentCostUsd: number;
}

/** 本章目标章节信息。 */
export interface BatchChapterWorkflowChapterInput {
  readonly id: string;
  readonly title: string;
  readonly contentText: string;
  readonly outline?: string;
}

/** `runBatchChapterWorkflow` 入参（Worker 任务边界，全部为纯数据）。 */
export interface BatchChapterWorkflowInput {
  readonly runId: string;
  readonly mode: WorkflowMode;
  readonly book: ContextBookInfo;
  readonly bookOutline?: ContextBookOutlineInput | null;
  /**
   * 作品已绑定的参考拆书蓝图（可选，省略 / `null` 时行为与既有流水线 100% 一致）。
   * 会同时注入 `showrunner` 拆细纲与 `writer` 成文 / 返工上下文。
   */
  readonly referenceBlueprint?: ContextReferenceBlueprintInput | null;
  readonly cards?: readonly ContextKnowledgeCardInput[];
  readonly recentSummaries?: readonly ContextRecentSummaryInput[];
  /**
   * 人物状态与伏笔账本（Change 8，可省）。
   * 省略时与 Change 4–7 的行为 100% 一致；传入后会注入 `story-ledger` 上下文分段，
   * 并作为 `deep_audit` 编辑精修 / 五维审校 / 账本校准的事实依据。
   */
  readonly storyLedger?: readonly ContextStoryLedgerInput[];
  /**
   * 本章查询向量（Change 8，可省）。与摘要 / 设定卡向量同维度时参与混合语义召回；
   * `null` 或省略时静默降级为纯关键词召回。
   */
  readonly queryEmbedding?: readonly number[] | null;
  readonly prevChapter?: ContextPrevChapterInput | null;
  readonly chapter: BatchChapterWorkflowChapterInput;
  readonly config: WorkflowRunConfig;
  /**
   * 单章执行阶段（可省，默认 `full`）。
   * `blueprint_hitl` 由 Worker 分两阶段驱动：先 `blueprint_only`，作者批准后再 `draft_from_blueprint`。
   */
  readonly phase?: BatchChapterWorkflowPhase;
  /**
   * 已人工审核（可能已在线修改）的章节蓝图。
   * 仅 `draft_from_blueprint` 阶段生效：直接作为成文骨架，不再花一次 `showrunner` 调用重规划。
   */
  readonly approvedBlueprint?: ChapterBlueprint | null;
  readonly models: BatchChapterWorkflowModels;
  readonly budget?: BatchChapterWorkflowBudget;
}

/** 阶段回调附带信息（返工轮次与审稿得分，供步骤时间线展示）。 */
export interface BatchChapterWorkflowStageMeta {
  readonly reworkCount?: number;
  readonly criticScore?: number | null;
}

/** 暂停/取消检查点返回值。 */
export type BatchChapterStopDecision = 'pause' | 'cancel' | null;

/** 单章工作流钩子（全部可选，纯回调，不涉及任何 Mastra 类型）。 */
export interface BatchChapterWorkflowHooks {
  /** 阶段流转回调（规划 / 成文 / 审稿 / 返工 / 摘要 / 完成） */
  onStageChange?: (
    stage: WorkflowStepStage,
    meta?: BatchChapterWorkflowStageMeta,
  ) => Promise<void> | void;
  /** 安全断点前的暂停 / 取消检查（每阶段与每轮返工前调用） */
  shouldStop?: () => Promise<BatchChapterStopDecision> | BatchChapterStopDecision;
  /** 外部取消信号（透传给 `ModelGateway`） */
  abortSignal?: AbortSignal;
  /** 仅供单元测试注入 Mock 模型；生产代码不应传入 */
  languageModelOverrides?: Partial<Record<AgentRole, import('ai').LanguageModel>>;
}

/** 工作流产出的纯业务结果（不含 Mastra 运行 ID）。 */
export interface BatchChapterWorkflowOutput {
  readonly stoppedReason: 'paused' | 'cancelled' | null;
  readonly plannedOutline: string | null;
  /** 结构化章节蓝图（`blueprint_hitl` / `deconstruct_imitate` 产出，其余模板为 null） */
  readonly plannedBlueprint: ChapterBlueprint | null;
  readonly contentText: string | null;
  readonly outputWordCount: number;
  readonly reworkCount: number;
  readonly criticReview: ParsedCriticReview | null;
  readonly extractedSummary: ParsedExtractedSummary | null;
  /** 五维深度审校报告（仅 `deep_audit` 且启用审校时产出，其余模板为 null） */
  readonly auditReport: WorkflowAuditReport | null;
  /** 记忆管家产出的账本增量（非 `deep_audit` / 未校准时为空数组） */
  readonly ledgerUpdates: readonly ParsedLedgerUpdate[];
  /** 去 AI 味前后对比报告（未开启去味或正文为空时为 null） */
  readonly deslopReport: WorkflowDeslopReport | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
}

/** `runBatchChapterWorkflow` 返回值（门面补齐工作流 ID 与 Mastra 运行 ID）。 */
export interface BatchChapterWorkflowResult extends BatchChapterWorkflowOutput {
  readonly workflowId: typeof BATCH_CHAPTER_WORKFLOW_ID;
  readonly mastraRunId: string;
}

/**
 * 构建工作流时的可选引擎钩子（仅供 `createFanXiaoshuoRuntime` 内部使用）。
 * 用于把 Step 内捕获到的网关错误原样交还给运行门面。
 */
export interface BatchChapterWorkflowEngineOptions {
  /** Step 内捕获到网关错误（预算熔断 / 上游错误）时的上报回调 */
  readonly onGatewayFailure?: (runId: string, error: ModelGatewayError) => void;
}

/* -------------------------------------------------------------------------- */
/*                              内部运行状态                                   */
/* -------------------------------------------------------------------------- */

/**
 * 工作流原始入参（门面把业务入参与钩子一起交给 Mastra）。
 * 钩子只存在于进程内，不会被序列化或落库。
 */
export interface BatchChapterWorkflowRunInput {
  readonly input: BatchChapterWorkflowInput;
  readonly hooks: BatchChapterWorkflowHooks;
}

/** Step 之间流转的可变状态（把输入、钩子与累计账本一次性带过 3 个 Step）。 */
export interface BatchChapterRunState {
  readonly input: BatchChapterWorkflowInput;
  readonly hooks: BatchChapterWorkflowHooks;
  /** 本次运行开始前批次已花费的费用（用于预算熔断判定） */
  readonly initialSpentCostUsd: number;
  stoppedReason: 'paused' | 'cancelled' | null;
  plannedOutline: string | null;
  plannedBlueprint: ChapterBlueprint | null;
  contentText: string | null;
  reworkCount: number;
  criticReview: ParsedCriticReview | null;
  /** `deep_audit` 五维审校报告（与其 `criticReview` 同步填充） */
  auditReport: WorkflowAuditReport | null;
  extractedSummary: ParsedExtractedSummary | null;
  /** `deep_audit` 记忆管家产出的账本增量 */
  ledgerUpdates: ParsedLedgerUpdate[];
  deslopReport: WorkflowDeslopReport | null;
  inputTokens: number;
  outputTokens: number;
  /** 本次运行累计产生的费用（不含 `initialSpentCostUsd`） */
  accruedCostUsd: number;
  /** Step 内捕获到的网关错误（由门面原样上抛） */
  failure: ModelGatewayError | null;
}

/** 审稿 / 返工循环的防御性迭代上限（正常路径远小于该值）。 */
const MAX_REVIEW_LOOP_ITERATIONS = 16;

/** 费用累加后的归一化精度（USD 保留 6 位小数，与库表 `numeric(12,6)` 对齐）。 */
function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/* -------------------------------------------------------------------------- */
/*                                 工具函数                                    */
/* -------------------------------------------------------------------------- */

/** 缺少某角色模型配置时的显式错误（绝不泄露任何密钥）。 */
function missingRoleModelError(role: AgentRole): ModelGatewayError {
  return new ModelGatewayError(
    `批量流水线缺少 ${role} 角色的模型配置，已阻止本次模型调用。`,
    { category: 'PROVIDER_ERROR', code: API_ERROR_CODES.INTERNAL_ERROR },
  );
}

/** 按角色取模型配置。 */
function resolveRoleModel(
  input: BatchChapterWorkflowInput,
  role: AgentRole,
): WorkflowRoleModelInput {
  const models = input.models;
  const model =
    role === 'showrunner'
      ? models.showrunner
      : role === 'writer'
        ? models.writer
        : role === 'critic'
          ? models.critic
          : models.lorekeeper;
  if (!model) throw missingRoleModelError(role);
  return model;
}

/** 构造当前时刻的实时预算上下文（`maxCostUsd` 为 null 时不传预算上限）。 */
function buildBudgetContext(state: BatchChapterRunState): BudgetContext | undefined {
  const budget = state.input.budget;
  if (!budget || budget.maxCostUsd === null) return undefined;
  return {
    runId: state.input.runId,
    maxCostUsd: budget.maxCostUsd,
    spentCostUsd: roundUsd(state.initialSpentCostUsd + state.accruedCostUsd),
  };
}

/** 通知阶段变化。 */
async function notifyStage(
  state: BatchChapterRunState,
  stage: WorkflowStepStage,
  meta?: BatchChapterWorkflowStageMeta,
): Promise<void> {
  const handler = state.hooks.onStageChange;
  if (!handler) return;
  if (meta === undefined) {
    await handler(stage);
    return;
  }
  await handler(stage, meta);
}

/**
 * 暂停 / 取消检查点。
 *
 * @returns `true` 表示已停止（`stoppedReason` 已被置位），调用方必须立即结束当前阶段。
 */
async function stopIfRequested(state: BatchChapterRunState): Promise<boolean> {
  if (state.stoppedReason !== null) return true;
  const shouldStop = state.hooks.shouldStop;
  if (!shouldStop) return false;
  const decision = await shouldStop();
  if (decision === 'pause') {
    state.stoppedReason = 'paused';
    return true;
  }
  if (decision === 'cancel') {
    state.stoppedReason = 'cancelled';
    return true;
  }
  return false;
}

/** 把运行状态收敛为工作流输出。 */
function buildOutput(state: BatchChapterRunState): BatchChapterWorkflowOutput {
  return {
    stoppedReason: state.stoppedReason,
    plannedOutline: state.plannedOutline,
    plannedBlueprint: state.plannedBlueprint,
    contentText: state.contentText,
    outputWordCount: countNovelWords(state.contentText ?? ''),
    reworkCount: state.reworkCount,
    criticReview: state.criticReview,
    extractedSummary: state.extractedSummary,
    auditReport: state.auditReport,
    ledgerUpdates: [...state.ledgerUpdates],
    deslopReport: state.deslopReport,
    inputTokens: state.inputTokens,
    outputTokens: state.outputTokens,
    estimatedCostUsd: roundUsd(state.accruedCostUsd),
  };
}

/* -------------------------------------------------------------------------- */
/*                            模板与阶段解析工具                               */
/* -------------------------------------------------------------------------- */

/** 解析工作流模板（未传 / 历史配置回退 `standard`，保证 Change 4 行为零改动）。 */
function resolveTemplate(input: BatchChapterWorkflowInput): WorkflowTemplate {
  return input.config.template ?? 'standard';
}

/** 解析单章执行阶段（未传回退 `full`）。 */
function resolvePhase(input: BatchChapterWorkflowInput): BatchChapterWorkflowPhase {
  return input.phase ?? 'full';
}

/** 归一化叙事节拍数（防御历史配置 / 手写任务负载传越界值）。 */
function resolveSegmentCount(input: BatchChapterWorkflowInput): number {
  const raw = input.config.segmentCount;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_WORKFLOW_SEGMENT_COUNT;
  }
  return Math.min(
    MAX_WORKFLOW_SEGMENT_COUNT,
    Math.max(MIN_WORKFLOW_SEGMENT_COUNT, Math.round(raw)),
  );
}

/** 解析平台风味（配置优先，其次回退绑定蓝图的平台）。 */
function resolvePlatformFlavor(input: BatchChapterWorkflowInput): ReferencePlatform | null {
  return input.config.platformFlavor ?? input.referenceBlueprint?.platformFlavor ?? null;
}

/** 拍平台风味转成最终使用的风味（`viral_deslop` 未配置时回退番茄）。 */
function resolveDraftingFlavor(
  input: BatchChapterWorkflowInput,
  template: WorkflowTemplate,
): ReferencePlatform | null {
  const resolved = resolvePlatformFlavor(input);
  if (template === 'viral_deslop') return resolved ?? DEFAULT_VIRAL_PLATFORM_FLAVOR;
  return resolved;
}

/** 拼接额外写作指令（过滤空白段，保持先后顺序：用户指令在前，模板指令在后）。 */
function composeInstruction(...parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n\n');
}

/** 解析分段成文使用的节拍数组（蓝图无节拍时按 `segmentCount` 确定性兜底）。 */
function resolveSceneBeats(
  blueprint: ChapterBlueprint,
  segmentCount: number,
): readonly string[] {
  const beats = blueprint.sceneBeats.map((beat) => beat.trim()).filter((beat) => beat.length > 0);
  if (beats.length > 0) return beats;
  return buildStandardSceneBeats(segmentCount);
}

/** 返工指令中保留的审校问题条数上限（与 `workflowStepDtoSchema.criticIssues` 对齐）。 */
const MAX_DEEP_AUDIT_REWORK_ISSUES = 15;

/**
 * 把五维审校结论投影为 Change 4 既有的 `ParsedCriticReview`（100% 向后兼容）。
 *
 * 作用：`criticScore` / `criticPassed` / `criticSummary` / `criticIssues` 等既有字段继续可用，
 * 同时把「低于及格线的弱项维度」显式转成返工指令交给 `buildChapterReworkPrompts`。
 */
function toCriticReview(
  review: ParsedDeepAuditReview,
  minPassScore: number,
): ParsedCriticReview {
  const dimensionKeys = Object.keys(review.dimensions) as (keyof WorkflowAuditDimensions)[];
  const dimensionDigest = dimensionKeys
    .map((key) => `${WORKFLOW_AUDIT_DIMENSION_LABELS[key]} ${review.dimensions[key]}`)
    .join(' / ');
  const weakDimensions = dimensionKeys
    .filter((key) => review.dimensions[key] < minPassScore)
    .map(
      (key) =>
        `【${WORKFLOW_AUDIT_DIMENSION_LABELS[key]}】仅 ${review.dimensions[key]} 分（及格线 ${minPassScore}），需重点修正。`,
    );

  const summaryLines = [review.summary, `五维得分：${dimensionDigest}`].filter(
    (line) => line.trim().length > 0,
  );

  return {
    score: review.overallScore,
    passed: review.passed,
    summary: summaryLines.join('\n'),
    issues: [...weakDimensions, ...review.issues].slice(0, MAX_DEEP_AUDIT_REWORK_ISSUES),
    reworkGuidance:
      weakDimensions.length > 0
        ? `优先修复以下弱项维度：${weakDimensions.join(' ')}`
        : '按审校问题清单逐条定向修订，保持剧情事实与篇幅不变。',
  };
}

/* -------------------------------------------------------------------------- */
/*                             Step / Workflow 定义                            */
/* -------------------------------------------------------------------------- */

const workflowInputSchema = z.custom<BatchChapterWorkflowRunInput>(() => true);
const runStateSchema = z.custom<BatchChapterRunState>(() => true);
const workflowOutputSchema = z.custom<BatchChapterWorkflowOutput>(() => true);

/**
 * 构建 `fanxiaoshuo-batch-chapter` 单章 Mastra 工作流。
 *
 * 工作流无状态（所有运行期数据都在 Step 之间的 `inputData` 里流转），
 * 因此可以被 `Mastra` 实例长期持有，并被不同批次、不同章节复用。
 */
export function createBatchChapterWorkflow(
  gateway: ModelGateway,
  options: BatchChapterWorkflowEngineOptions = {},
) {
  /** 统一网关调用：解析模型、注入实时预算、累计 Token 与费用。 */
  async function generateForRole(
    state: BatchChapterRunState,
    role: AgentRole,
    scene: string,
    prompts: { readonly system: string; readonly prompt: string },
  ): Promise<string> {
    const model = resolveRoleModel(state.input, role);
    const budgetContext = buildBudgetContext(state);
    const override = state.hooks.languageModelOverrides?.[role];
    const maxOutputTokens = model.maxOutputTokens ?? undefined;
    const abortSignal = state.hooks.abortSignal;

    const result = await gateway.generateText({
      config: model.config,
      role,
      scene,
      system: prompts.system,
      prompt: prompts.prompt,
      ...(model.temperature === undefined ? {} : { temperature: model.temperature }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(override === undefined ? {} : { languageModelOverride: override }),
      ...(abortSignal === undefined ? {} : { abortSignal }),
      ...(budgetContext === undefined ? {} : { budgetContext }),
    });

    state.inputTokens += result.inputTokens;
    state.outputTokens += result.outputTokens;
    state.accruedCostUsd = roundUsd(state.accruedCostUsd + result.estimatedCostUsd);
    return result.text;
  }

  /**
   * 受控执行一个阶段的业务逻辑。
   *
   * 网关错误（含预算熔断）在这里被捕获并上报给门面原样上抛，
   * 其余异常继续保持抛出，让 Mastra 明确标记为失败。
   */
  async function guarded(
    state: BatchChapterRunState,
    body: () => Promise<void>,
  ): Promise<void> {
    if (state.failure !== null) return;
    try {
      await body();
    } catch (error) {
      if (!isModelGatewayError(error)) throw error;
      state.failure = error;
      options.onGatewayFailure?.(state.input.runId, error);
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                    多模板执行分支（Change 7）                            */
  /* ---------------------------------------------------------------------- */

  /** 分段起草一段的共享上下文（一拍与一拍之间只换节拍，不换世界观与细纲）。 */
  interface SegmentDraftContext {
    readonly baseSystemPrompt: string;
    readonly baseUserPrompt: string;
    /** 本章细纲文本（无结构化蓝图的 `write_chapters` 模式用它兜底成拍） */
    readonly outline: string;
    /** 整章目标字数（已解析过默认值） */
    readonly targetWords: number;
    readonly platformFlavor: ReferencePlatform | null;
  }

  /** 审稿返工循环的共享上下文。 */
  interface ReviewLoopContext {
    readonly baseSystemPrompt: string;
    readonly baseUserPrompt: string;
    readonly outline: string;
    readonly contentText: string;
    readonly targetWords: number | undefined;
  }

  /**
   * `deconstruct_imitate`：按叙事节拍串行起草，再做一次衔接精修。
   *
   * 安全约束：
   * - 每一拍模型调用前都过 `stopIfRequested`（暂停 / 取消立即收敛）并透传最新 `budgetContext`；
   * - 每一拍只携带前文尾部 ~800 字，避免上下文随拍数线性膨胀；
   * - 精修阶段意外空输出时回退到拼接初稿，绝不把正文写成空字符串。
   *
   * @returns 最终正文；`null` 表示已停止（已写内容保留在 `state.contentText`）
   */
  async function runSegmentedDraft(
    state: BatchChapterRunState,
    context: SegmentDraftContext,
  ): Promise<string | null> {
    const input = state.input;
    const segmentCount = resolveSegmentCount(input);
    const blueprint =
      state.plannedBlueprint ??
      parseStructuredBlueprint(context.outline, input.chapter.title, segmentCount);
    const beats = resolveSceneBeats(blueprint, segmentCount);
    // 节拍表与提示词内联的蓝图必须一致（蓝图节拍被标准化兜底时以最终节拍为准）。
    const alignedBlueprint: ChapterBlueprint =
      blueprint.sceneBeats.length === beats.length
        ? blueprint
        : { ...blueprint, sceneBeats: [...beats] };
    const targetBeatWords = Math.max(1, Math.round(context.targetWords / beats.length));

    await notifyStage(state, 'segmenting');

    const parts: string[] = [];
    for (let beatIndex = 0; beatIndex < beats.length; beatIndex += 1) {
      if (await stopIfRequested(state)) return null;

      const prompts = buildSegmentDraftPrompts({
        baseSystemPrompt: context.baseSystemPrompt,
        baseUserPrompt: context.baseUserPrompt,
        blueprint: alignedBlueprint,
        beatIndex,
        totalBeats: beats.length,
        beatDescription: beats[beatIndex] ?? '',
        previousText: parts.join('\n\n'),
        targetBeatWords,
        referenceBlueprint: input.referenceBlueprint ?? null,
        platformFlavor: context.platformFlavor,
      });

      const segment = (
        await generateForRole(state, 'writer', USAGE_SCENES.chapterWrite, prompts)
      ).trim();
      if (segment) parts.push(segment);
      state.contentText = parts.join('\n\n');
    }

    // 最后一拍写完后再检一次暂停 / 取消，避免已停止的批次继续花钱做精修。
    if (await stopIfRequested(state)) return null;

    const draftText = parts.join('\n\n');
    await notifyStage(state, 'refining');

    const refined = (
      await generateForRole(
        state,
        'writer',
        USAGE_SCENES.chapterWrite,
        buildSegmentRefinePrompts({
          baseSystemPrompt: context.baseSystemPrompt,
          chapterTitle: input.chapter.title,
          blueprint: alignedBlueprint,
          draftText,
          totalBeats: beats.length,
          targetWords: context.targetWords,
          platformFlavor: context.platformFlavor,
        }),
      )
    ).trim();

    const finalText = refined || draftText;
    state.contentText = finalText;
    return finalText;
  }

  /**
   * 审稿返工循环（4 套模板共用）。
   *
   * @returns 最终正文；`null` 表示循环内被暂停 / 取消中断
   */
  async function runReviewLoop(
    state: BatchChapterRunState,
    context: ReviewLoopContext,
  ): Promise<string | null> {
    const input = state.input;
    const maxReworkRounds = Math.max(0, input.config.maxReworkRounds);
    let contentText = context.contentText;
    let iterations = 0;

    while (iterations < MAX_REVIEW_LOOP_ITERATIONS) {
      iterations += 1;

      if (await stopIfRequested(state)) return null;

      await notifyStage(state, 'reviewing');

      const rawReview = await generateForRole(
        state,
        'critic',
        USAGE_SCENES.chapterReview,
        buildChapterCriticPrompts({
          bookTitle: input.book.title,
          chapterTitle: input.chapter.title,
          minPassScore: input.config.minPassScore,
          bookOutline: input.bookOutline ?? null,
          cards: input.cards ?? [],
          recentSummaries: input.recentSummaries ?? [],
          chapterOutline: context.outline || null,
          contentText,
          ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
        }),
      );

      const review = parseCriticReview(rawReview, input.config.minPassScore);
      state.criticReview = review;

      if (review.passed) return contentText;
      if (state.reworkCount >= maxReworkRounds) return contentText;
      if (await stopIfRequested(state)) return null;

      state.reworkCount += 1;
      await notifyStage(state, 'reworking', {
        reworkCount: state.reworkCount,
        criticScore: review.score,
      });

      const reworkPrompts = buildChapterReworkPrompts({
        baseSystemPrompt: context.baseSystemPrompt,
        baseUserPrompt: context.baseUserPrompt,
        previousDraft: contentText,
        review,
        round: state.reworkCount,
        maxRounds: Math.max(1, maxReworkRounds),
        chapterTitle: input.chapter.title,
        ...(context.targetWords === undefined ? {} : { targetWords: context.targetWords }),
      });

      contentText = (
        await generateForRole(state, 'writer', USAGE_SCENES.chapterWrite, reworkPrompts)
      ).trim();
      state.contentText = contentText;
    }

    return contentText;
  }

  /**
   * `deep_audit` 五维审校返工循环。
   *
   * 与 Change 4 的 `runReviewLoop` 共享同一套安全骨架（每轮先 `stopIfRequested`、
   * 透传实时预算），差异在于：
   * - 使用五维结构化审校 Prompt + `parseDeepAuditReview`；
   * - 同步写回 `state.auditReport`（五维得分）与 `state.criticReview`（既有字段兼容）；
   * - 未及格时把弱项维度与问题注入 `buildChapterReworkPrompts` 触发返工。
   *
   * @returns 最终正文；`null` 表示循环内被暂停 / 取消中断
   */
  async function runDeepAuditReviewLoop(
    state: BatchChapterRunState,
    context: ReviewLoopContext,
  ): Promise<string | null> {
    const input = state.input;
    const minPassScore = input.config.minPassScore;
    const maxReworkRounds = Math.max(0, input.config.maxReworkRounds);
    let contentText = context.contentText;
    let iterations = 0;

    while (iterations < MAX_REVIEW_LOOP_ITERATIONS) {
      iterations += 1;

      if (await stopIfRequested(state)) return null;

      await notifyStage(state, 'reviewing');

      const rawReview = await generateForRole(
        state,
        'critic',
        USAGE_SCENES.chapterReview,
        buildDeepAuditCriticPrompts({
          bookTitle: input.book.title,
          chapterTitle: input.chapter.title,
          contentText,
          minPassScore,
          bookOutline: input.bookOutline ?? null,
          cards: input.cards ?? [],
          ...(input.storyLedger === undefined ? {} : { storyLedger: input.storyLedger }),
          recentSummaries: input.recentSummaries ?? [],
          chapterOutline: context.outline || null,
          ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
        }),
      );

      const review = parseDeepAuditReview(rawReview, minPassScore);
      state.auditReport = {
        overallScore: review.overallScore,
        passed: review.passed,
        dimensions: review.dimensions,
        summary: review.summary,
        issues: [...review.issues],
        ledgerUpdatesCount: state.ledgerUpdates.length,
      };
      state.criticReview = toCriticReview(review, minPassScore);

      if (review.passed) return contentText;
      if (state.reworkCount >= maxReworkRounds) return contentText;
      if (await stopIfRequested(state)) return null;

      state.reworkCount += 1;
      await notifyStage(state, 'reworking', {
        reworkCount: state.reworkCount,
        criticScore: review.overallScore,
      });

      const reworkPrompts = buildChapterReworkPrompts({
        baseSystemPrompt: context.baseSystemPrompt,
        baseUserPrompt: context.baseUserPrompt,
        previousDraft: contentText,
        review: toCriticReview(review, minPassScore),
        round: state.reworkCount,
        maxRounds: Math.max(1, maxReworkRounds),
        chapterTitle: input.chapter.title,
        ...(context.targetWords === undefined ? {} : { targetWords: context.targetWords }),
      });

      contentText = (
        await generateForRole(state, 'writer', USAGE_SCENES.chapterWrite, reworkPrompts)
      ).trim();
      state.contentText = contentText;
    }

    return contentText;
  }

  /**
   * 去 AI 味定向精修（`viral_deslop` 强制 / `enableDeslop` 显式开启）。
   *
   * 流程：`scanAiCliches` 前置扫描 → `deslopping` 阶段定向重写 → 复扫生成前后对比报告。
   * 扫描零命中且非 `viral_deslop` 时只记录 `applied: false` 的报告，不白花一次模型调用。
   */
  async function runDeslopPass(
    state: BatchChapterRunState,
    template: WorkflowTemplate,
  ): Promise<void> {
    const input = state.input;
    const enabled = input.config.enableDeslop === true || template === 'viral_deslop';
    if (!enabled || state.stoppedReason !== null) return;

    const contentText = (state.contentText ?? '').trim();
    if (!contentText) return;

    const forbiddenCliches = input.referenceBlueprint?.blueprint?.styleDna?.forbiddenCliches ?? [];
    const platformFlavor = resolveDraftingFlavor(input, template);
    const beforeScan = scanAiCliches(contentText, forbiddenCliches);

    if (beforeScan.totalMatches === 0 && template !== 'viral_deslop') {
      state.deslopReport = {
        applied: false,
        beforeClicheCount: 0,
        afterClicheCount: 0,
        matchedCliches: [],
        scoreBefore: beforeScan.aiFlavorScore,
        scoreAfter: beforeScan.aiFlavorScore,
      };
      return;
    }

    if (await stopIfRequested(state)) return;
    await notifyStage(state, 'deslopping');

    const rewritten = (
      await generateForRole(
        state,
        'writer',
        USAGE_SCENES.chapterDeslop,
        buildDeslopPrompts({
          chapterTitle: input.chapter.title,
          contentText,
          matchedCliches: beforeScan.uniqueCliches,
          extraForbidden: forbiddenCliches,
          platformFlavor,
        }),
      )
    ).trim();

    if (rewritten) state.contentText = rewritten;

    const afterScan = scanAiCliches(state.contentText ?? '', forbiddenCliches);
    state.deslopReport = {
      applied: true,
      beforeClicheCount: beforeScan.totalMatches,
      afterClicheCount: afterScan.totalMatches,
      matchedCliches: beforeScan.uniqueCliches.slice(0, MAX_DESLOP_MATCHED_CLICHES),
      scoreBefore: beforeScan.aiFlavorScore,
      scoreAfter: afterScan.aiFlavorScore,
    };
  }

  const planOutlineStep = createStep({
    id: 'plan-outline',
    inputSchema: workflowInputSchema,
    outputSchema: runStateSchema,
    execute: async ({ inputData }) => {
      const { input, hooks } = inputData;
      const state: BatchChapterRunState = {
        input,
        hooks,
        initialSpentCostUsd: input.budget?.spentCostUsd ?? 0,
        stoppedReason: null,
        plannedOutline: null,
        plannedBlueprint: null,
        contentText: null,
        reworkCount: 0,
        criticReview: null,
        auditReport: null,
        extractedSummary: null,
        ledgerUpdates: [],
        deslopReport: null,
        inputTokens: 0,
        outputTokens: 0,
        accruedCostUsd: 0,
        failure: null,
      };

      const template = resolveTemplate(input);
      const phase = resolvePhase(input);

      // `blueprint_hitl` 第二阶段：作者已在线确认（可能已修改）蓝图，直接采用，
      // 绝不重复调用 `showrunner` 重规划，也不额外花钱。
      if (phase === 'draft_from_blueprint') {
        const approved = input.approvedBlueprint ?? null;
        if (approved) {
          state.plannedBlueprint = approved;
          state.plannedOutline = formatChapterBlueprintAsOutline(approved);
        }
        return state;
      }

      if (input.mode !== 'outline_only' && input.mode !== 'full_pipeline') {
        return state;
      }

      // 结构化蓝图路径：`blueprint_hitl` 全流程，或 `deconstruct_imitate` 需要分拍骶架时。
      // （走到这里的 mode 已限定为 `outline_only` / `full_pipeline`，两者都需要先产出骶架）
      const usesStructuredBlueprint = template === 'blueprint_hitl' || template === 'deconstruct_imitate';

      await guarded(state, async () => {
        if (await stopIfRequested(state)) return;
        await notifyStage(state, 'planning');

        const platformFlavor = resolveDraftingFlavor(input, template);
        const segmentCount = resolveSegmentCount(input);

        if (usesStructuredBlueprint) {
          const raw = await generateForRole(
            state,
            'showrunner',
            USAGE_SCENES.outlinePlan,
            buildStructuredBlueprintPrompts({
              bookTitle: input.book.title,
              ...(input.book.genre === undefined ? {} : { genre: input.book.genre }),
              bookOutline: input.bookOutline ?? null,
              referenceBlueprint: input.referenceBlueprint ?? null,
              cards: input.cards ?? [],
              recentSummaries: input.recentSummaries ?? [],
              prevChapter: input.prevChapter ?? null,
              chapterTitle: input.chapter.title,
              segmentCount,
              platformFlavor,
              ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
            }),
          );

          const blueprint = parseStructuredBlueprint(raw, input.chapter.title, segmentCount);
          state.plannedBlueprint = blueprint;
          state.plannedOutline = formatChapterBlueprintAsOutline(blueprint);

          // Phase A：蓝图就绪后停在 `blueprint_ready`，交由 Worker 置为 `awaiting_approval`。
          if (phase === 'blueprint_only') {
            await notifyStage(state, 'blueprint_ready');
          }
          return;
        }

        // 其余模板保持 Change 4 的标准细纲路径；`viral_deslop` 额外叠加平台风味指令。
        const instruction = composeInstruction(
          input.config.instruction,
          template === 'viral_deslop'
            ? buildPlatformFlavorDirective(platformFlavor ?? DEFAULT_VIRAL_PLATFORM_FLAVOR)
            : '',
        );

        const prompts = buildChapterOutlinePrompts({
          bookTitle: input.book.title,
          ...(input.book.genre === undefined ? {} : { genre: input.book.genre }),
          bookOutline: input.bookOutline ?? null,
          referenceBlueprint: input.referenceBlueprint ?? null,
          cards: input.cards ?? [],
          recentSummaries: input.recentSummaries ?? [],
          prevChapter: input.prevChapter ?? null,
          chapterTitle: input.chapter.title,
          existingOutline: input.chapter.outline ?? null,
          ...(instruction ? { instruction } : {}),
        });

        const raw = await generateForRole(state, 'showrunner', USAGE_SCENES.outlinePlan, prompts);
        const planned = parsePlannedOutline(raw);
        state.plannedOutline = planned || input.chapter.outline?.trim() || null;
      });

      return state;
    },
  });

  const draftAndReviewStep = createStep({
    id: 'draft-and-review',
    inputSchema: runStateSchema,
    outputSchema: runStateSchema,
    execute: async ({ inputData }) => {
      const state = inputData;
      const input = state.input;
      const template = resolveTemplate(input);
      const phase = resolvePhase(input);

      // Phase A（仅蓝图）：绝不发起任何 writer / critic 调用，也不产生任何正文费用。
      if (phase === 'blueprint_only') return state;

      if (input.mode !== 'write_chapters' && input.mode !== 'full_pipeline') return state;

      await guarded(state, async () => {
        if (await stopIfRequested(state)) return;

        // 分段成文有自己的 `segmenting` / `refining` 阶段，不再重复发 `writing`。
        if (template !== 'deconstruct_imitate') {
          await notifyStage(state, 'writing');
        }

        const outline = state.plannedOutline ?? input.chapter.outline?.trim() ?? '';
        const targetWords = input.config.targetWords;
        const platformFlavor = resolveDraftingFlavor(input, template);
        const instruction =
          template === 'viral_deslop'
            ? composeInstruction(
                input.config.instruction,
                buildPlatformFlavorDirective(platformFlavor ?? DEFAULT_VIRAL_PLATFORM_FLAVOR),
              )
            : input.config.instruction;

        const assembled = assembleChapterContext({
          book: input.book,
          outline: input.bookOutline ?? null,
          referenceBlueprint: input.referenceBlueprint ?? null,
          cards: input.cards ?? [],
          recentSummaries: input.recentSummaries ?? [],
          ...(input.storyLedger === undefined ? {} : { storyLedger: input.storyLedger }),
          prevChapter: input.prevChapter ?? null,
          chapter: {
            title: input.chapter.title,
            contentText: input.chapter.contentText,
            ...(outline ? { outline } : {}),
          },
          options: {
            action: 'continue',
            role: 'writer',
            instruction,
            maxContextTokens: input.config.maxContextTokens,
            includeOutline: true,
            queryEmbedding: input.queryEmbedding ?? null,
            ...(targetWords === undefined ? {} : { targetWords }),
          },
        });

        const baseSystemPrompt = assembled.systemPrompt;
        const baseUserPrompt = assembled.userPrompt;
        const resolvedTargetWords =
          targetWords ?? input.book.targetChapterWords ?? DEFAULT_TARGET_CHAPTER_WORDS;

        let contentText: string | null;
        if (template === 'deconstruct_imitate') {
          // 拆书仿写：按叙事节拍串行成文 + 一次衔接精修。
          contentText = await runSegmentedDraft(state, {
            baseSystemPrompt,
            baseUserPrompt,
            outline,
            targetWords: resolvedTargetWords,
            platformFlavor,
          });
        } else {
          contentText = (
            await generateForRole(state, 'writer', USAGE_SCENES.chapterWrite, {
              system: baseSystemPrompt,
              prompt: baseUserPrompt,
            })
          ).trim();
          state.contentText = contentText;
        }

        // 分段起草途中被暂停 / 取消：保留已写内容，直接收敛。
        if (contentText === null) return;

        // `deep_audit` 第二阶段：编辑逐句精修（事实零变更，只改写法与画面感）。
        if (template === 'deep_audit') {
          if (await stopIfRequested(state)) return;
          await notifyStage(state, 'editing');

          const edited = (
            await generateForRole(
              state,
              'writer',
              USAGE_SCENES.chapterEdit,
              buildChapterEditorPrompts({
                bookTitle: input.book.title,
                chapterTitle: input.chapter.title,
                contentText,
                outline: outline || null,
                ...(input.storyLedger === undefined ? {} : { storyLedger: input.storyLedger }),
                referenceBlueprint: input.referenceBlueprint ?? null,
                platformFlavor,
                ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
              }),
            )
          ).trim();

          // 精修意外空输出时保留初稿，绝不把正文写成空字符串。
          if (edited) {
            contentText = edited;
            state.contentText = edited;
          }
        }

        if (input.config.enableCritic) {
          const reviewed =
            template === 'deep_audit'
              ? await runDeepAuditReviewLoop(state, {
                  baseSystemPrompt,
                  baseUserPrompt,
                  outline,
                  contentText,
                  targetWords,
                })
              : await runReviewLoop(state, {
                  baseSystemPrompt,
                  baseUserPrompt,
                  outline,
                  contentText,
                  targetWords,
                });
          if (reviewed === null) return;
          contentText = reviewed;
          state.contentText = contentText;
        }

        // 去 AI 味：`viral_deslop` 强制，其余模板按 `enableDeslop` 开关。
        await runDeslopPass(state, template);
      });

      return state;
    },
  });

  const extractSummaryStep = createStep({
    id: 'extract-summary',
    inputSchema: runStateSchema,
    outputSchema: workflowOutputSchema,
    execute: async ({ inputData }) => {
      const state = inputData;
      const input = state.input;

      // Phase A（仅蓝图）：不提炼摘要、也不通知 `done`，保留 `blueprint_ready` 阶段供人工审核。
      if (resolvePhase(input) === 'blueprint_only') {
        return buildOutput(state);
      }

      await guarded(state, async () => {
        const template = resolveTemplate(input);
        const hasContent = (state.contentText ?? '').trim().length > 0;
        const shouldSummarize =
          input.mode !== 'outline_only' &&
          input.config.enableSummary &&
          hasContent &&
          state.stoppedReason === null;

        if (shouldSummarize) {
          if (await stopIfRequested(state)) return;

          await notifyStage(state, 'summarizing');

          const prompts = buildSummaryExtractPrompts({
            bookTitle: input.book.title,
            chapterTitle: input.chapter.title,
            contentText: state.contentText ?? '',
            existingOutline: state.plannedOutline ?? input.chapter.outline ?? undefined,
            ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
          });

          const raw = await generateForRole(state, 'lorekeeper', USAGE_SCENES.loreExtract, prompts);
          state.extractedSummary = parseExtractedSummary(raw);
        }

        // `deep_audit` 第四阶段：记忆管家校准人物状态与伏笔账本。
        const shouldReconcile =
          template === 'deep_audit' &&
          input.mode !== 'outline_only' &&
          hasContent &&
          state.stoppedReason === null;
        if (!shouldReconcile) return;
        if (await stopIfRequested(state)) return;

        await notifyStage(state, 'reconciling');

        const rawLedger = await generateForRole(
          state,
          'lorekeeper',
          USAGE_SCENES.memoryReconcile,
          buildLedgerReconcilePrompts({
            bookTitle: input.book.title,
            chapterTitle: input.chapter.title,
            contentText: state.contentText ?? '',
            existingLedger: input.storyLedger ?? [],
            ...(input.config.instruction ? { instruction: input.config.instruction } : {}),
          }),
        );

        state.ledgerUpdates = parseLedgerReconciliation(rawLedger);
        if (state.auditReport !== null) {
          state.auditReport = {
            ...state.auditReport,
            ledgerUpdatesCount: state.ledgerUpdates.length,
          };
        }
      });

      if (state.failure === null && state.stoppedReason === null) {
        await notifyStage(state, 'done');
      }

      return buildOutput(state);
    },
  });

  return createWorkflow({
    id: BATCH_CHAPTER_WORKFLOW_ID,
    inputSchema: workflowInputSchema,
    outputSchema: workflowOutputSchema,
  })
    .then(planOutlineStep)
    .then(draftAndReviewStep)
    .then(extractSummaryStep)
    .commit();
}
