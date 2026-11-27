import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  workflowEventSchema,
  workflowRunConfigSchema,
  type AgentRole,
  type ApiErrorCode,
  type ChapterBlueprint,
  type WorkflowAuditReport,
  type WorkflowDeslopReport,
  type WorkflowEvent,
  type WorkflowMode,
  type WorkflowPauseReason,
  type WorkflowRunConfig,
  type WorkflowRunStatus,
  type WorkflowStepStage,
  type WorkflowStepStatus,
} from '@fanxiaoshuo/shared';
import {
  BATCH_CHAPTER_WORKFLOW_ID,
  BudgetExceededError,
  ModelGatewayError,
  resolvedModelConfigSchema,
  type BatchChapterWorkflowHooks,
  type BatchChapterWorkflowInput,
  type BatchChapterWorkflowResult,
  type ContextReferenceBlueprintInput,
  type ParsedLedgerUpdate,
  type ResolvedModelConfig,
  type WorkflowRoleModelInput,
} from '@fanxiaoshuo/agents';
import { silentWorkerLogger } from '../logger.js';
import type { WorkflowEventPublisher } from '../events/workflow-events.js';
import type {
  ChapterContextData,
  PersistChapterOutputsInput,
  StepBlueprintReadyData,
  StepCompletionData,
  StepFailureData,
  StepResetUsage,
  WorkflowControlState,
  WorkflowRunSnapshot,
  WorkflowRunTotalsSnapshot,
  WorkflowRunWithSteps,
  WorkflowStepSnapshot,
  WorkflowStore,
} from '../db/workflow-repository.js';
import {
  createWorkflowJobProcessor,
  type WorkflowEmbedTextParams,
  type WorkflowJobProcessor,
  type WorkflowJobRuntime,
} from '../jobs/workflow-job.js';

/* -------------------------------------------------------------------------- */
/*                                  测试夹具                                   */
/* -------------------------------------------------------------------------- */

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const BOOK_ID = '22222222-2222-4222-8222-222222222222';
const CH1_ID = '33333333-3333-4333-8333-333333333333';
const CH2_ID = '44444444-4444-4444-8444-444444444444';
const STEP1_ID = '55555555-5555-4555-8555-555555555555';
const STEP2_ID = '66666666-6666-4666-8666-666666666666';
const API_KEY = 'sk-unit-test-secret-key-0001';

const DEFAULT_CONFIG: WorkflowRunConfig = workflowRunConfigSchema.parse({});

/** 作品已绑定的拆书蓝图（透传断言用）。 */
const REFERENCE_BLUEPRINT_FIXTURE: ContextReferenceBlueprintInput = {
  title: '爆款样板书',
  platformFlavor: 'fanqie',
  genre: '都市',
  summary: '拆书总览',
  blueprint: {
    goldenThreeChapters: {
      openingHook: '开局三行内出现强冲突',
      chapter1Goal: '交代困境并抛出追读悬念',
      chapter2Goal: '首次反打与爽点兑现',
      chapter3Goal: '完成首个闭环并升级矛盾',
      pacingCurve: '紧张 → 短暂喘息 → 再次加压',
    },
    styleDna: {
      pov: '第三人称限制视角',
      sentenceRhythm: '短句为主，关键处单句成段',
      dialogueRatio: '对话约 40%',
      emotionalTone: '冷峻中带热血',
      signatureTechniques: ['信息差反打', '章末悬念'],
      forbiddenCliches: ['倒吸一口凉气', '眼中闪过一丝精芒'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级',
      hookDensity: '每章 2–3 个钩子',
      payoffStyle: '每两章兑现一次小爽点',
      cliffhangerFormula: '底牌即将揭开前断章',
    },
    characterArchetypes: [
      {
        roleType: '开局被低估的少年',
        traits: '隐忍、算计精准',
        dynamicWithProtagonist: '镜像对照，推动主角自证',
      },
    ],
    promptDirective: '全程短句推进，严守每章两钩一章末悬念，严禁出现原文套话。',
  },
};

/** 结构化章节蓝图夹具（Phase A 产出 / Phase B 作者修改后放行）。 */
const BLUEPRINT_FIXTURE: ChapterBlueprint = {
  chapterGoal: '交代主角困境并抛出追读悬念',
  sceneBeats: ['主角被逼入死角', '意外底牌初现'],
  coreConflict: '资源与尊严的双重争夺',
  turningPoint: '底牌提前暴露',
  foreshadowingHooks: ['神秘令牌来历'],
  characterStates: ['主角轻伤，心态转为冷静'],
  endingHook: '门外传来不属于活人的脚步声',
};

/** 作者在线编辑后的蓝图（转折点与章尾钩子被修改）。 */
const EDITED_BLUEPRINT_FIXTURE: ChapterBlueprint = {
  ...BLUEPRINT_FIXTURE,
  turningPoint: '主角主动示弱诱敌深入',
  endingHook: '令牌突然自行发热',
};

/** 去 AI 味前后对比报告夹具。 */
const DESLOP_REPORT_FIXTURE: WorkflowDeslopReport = {
  applied: true,
  beforeClicheCount: 12,
  afterClicheCount: 2,
  matchedCliches: ['不由得', '眼中闪过一丝', '空气仿佛凝固'],
  scoreBefore: 58,
  scoreAfter: 94,
};

interface FakeRun {
  id: string;
  bookId: string;
  bookTitle: string;
  mode: WorkflowMode;
  status: WorkflowRunStatus;
  config: WorkflowRunConfig;
  template: WorkflowRunSnapshot['template'];
  blueprintApproved: boolean;
  approvedAt: string | null;
  totalSteps: number;
  completedSteps: number;
  failedSteps: number;
  maxCostUsd: number | null;
  spentCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  pauseRequested: boolean;
  cancelRequested: boolean;
  pauseReason: WorkflowPauseReason | null;
  errorCode: ApiErrorCode | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

interface FakeStep {
  id: string;
  runId: string;
  chapterId: string;
  stepIndex: number;
  chapterTitleSnapshot: string;
  status: WorkflowStepStatus;
  stage: WorkflowStepStage;
  reworkCount: number;
  criticScore: number | null;
  backupRevisionId: string | null;
  blueprint: ChapterBlueprint | null;
  deslopReport: WorkflowDeslopReport | null;
  auditReport: WorkflowAuditReport | null;
}

function createRun(overrides: Partial<FakeRun> = {}): FakeRun {
  return {
    id: RUN_ID,
    bookId: BOOK_ID,
    bookTitle: '测试之书',
    mode: 'full_pipeline',
    status: 'queued',
    config: DEFAULT_CONFIG,
    template: 'standard',
    blueprintApproved: false,
    approvedAt: null,
    totalSteps: 2,
    completedSteps: 0,
    failedSteps: 0,
    maxCostUsd: 5,
    spentCostUsd: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    pauseRequested: false,
    cancelRequested: false,
    pauseReason: null,
    errorCode: null,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function createStep(index: number, overrides: Partial<FakeStep> = {}): FakeStep {
  const chapterId = index === 0 ? CH1_ID : CH2_ID;
  return {
    id: index === 0 ? STEP1_ID : STEP2_ID,
    runId: RUN_ID,
    chapterId,
    stepIndex: index,
    chapterTitleSnapshot: index === 0 ? '第1章 初入江湖' : '第2章 风云再起',
    status: 'pending',
    stage: 'idle',
    reworkCount: 0,
    criticScore: null,
    backupRevisionId: null,
    blueprint: null,
    deslopReport: null,
    auditReport: null,
    ...overrides,
  };
}

function createContext(
  chapterId: string,
  title: string,
  overrides: Partial<ChapterContextData> = {},
): ChapterContextData {
  return {
    book: { title: '测试之书', genre: '玄幻', synopsis: '简介', targetChapterWords: 3000 },
    bookOutline: {
      mainPlot: '主线',
      worldSetting: '世界观',
      styleGuide: '文风',
      endingPlan: '结局',
    },
    cards: [],
    recentSummaries: [],
    prevChapter: null,
    chapter: { id: chapterId, title, contentText: '', outline: null },
    ...overrides,
  };
}

interface FakeStoreHandle {
  readonly store: WorkflowStore;
  readonly run: FakeRun;
  readonly steps: FakeStep[];
  readonly persistCalls: PersistChapterOutputsInput[];
  readonly ledgerUpserts: Array<{
    bookId: string;
    chapterId: string;
    chapterTitle: string;
    updates: readonly ParsedLedgerUpdate[];
  }>;
  readonly embeddingWrites: Array<{
    chapterId: string;
    embedding: readonly number[];
    modelRef: string;
  }>;
  readonly contextLoads: Array<{
    bookId: string;
    chapterId: string;
    referenceBlueprintId: string | null;
  }>;
  readonly order: string[];
}

function createFakeStore(init: {
  run: FakeRun;
  steps: FakeStep[];
  contexts: Record<string, ChapterContextData>;
  onPersist?: (input: PersistChapterOutputsInput, contexts: Record<string, ChapterContextData>) => void;
  /** 关闭账本 / 向量刷新能力模拟旧版 Store（验证优雅降级路径） */
  supportsMemoryWrites?: boolean;
}): FakeStoreHandle {
  const { run, steps, contexts } = init;
  const persistCalls: PersistChapterOutputsInput[] = [];
  const ledgerUpserts: FakeStoreHandle['ledgerUpserts'] = [];
  const embeddingWrites: FakeStoreHandle['embeddingWrites'] = [];
  const contextLoads: Array<{
    bookId: string;
    chapterId: string;
    referenceBlueprintId: string | null;
  }> = [];
  const order: string[] = [];

  const snapshotRun = (): WorkflowRunSnapshot => ({ ...run });

  const snapshotSteps = (): WorkflowStepSnapshot[] => steps.map((step) => ({ ...step }));

  const recompute = (): void => {
    run.completedSteps = steps.filter((step) => step.status === 'completed').length;
    run.failedSteps = steps.filter((step) => step.status === 'failed').length;
  };

  const totals = (): WorkflowRunTotalsSnapshot => ({
    status: run.status,
    totalSteps: run.totalSteps,
    completedSteps: run.completedSteps,
    failedSteps: run.failedSteps,
    spentCostUsd: run.spentCostUsd,
    maxCostUsd: run.maxCostUsd,
    totalInputTokens: run.totalInputTokens,
    totalOutputTokens: run.totalOutputTokens,
  });

  const findStep = (stepId: string): FakeStep => {
    const step = steps.find((item) => item.id === stepId);
    if (!step) {
      throw new Error(`FakeStore: 未找到步骤 ${stepId}`);
    }
    return step;
  };

  const store: WorkflowStore = {
    async loadRunWithSteps(): Promise<WorkflowRunWithSteps> {
      order.push('load');
      return { run: snapshotRun(), steps: snapshotSteps() };
    },

    async readRunControlState(): Promise<WorkflowControlState> {
      return {
        status: run.status,
        pauseRequested: run.pauseRequested,
        cancelRequested: run.cancelRequested,
        maxCostUsd: run.maxCostUsd,
        spentCostUsd: run.spentCostUsd,
      };
    },

    async markRunRunning(): Promise<void> {
      run.status = 'running';
      run.startedAt = run.startedAt ?? new Date(0).toISOString();
      run.pauseReason = null;
      run.errorCode = null;
      run.errorMessage = null;
    },

    async markRunPaused(_runId: string, reason: WorkflowPauseReason): Promise<WorkflowRunTotalsSnapshot> {
      run.status = 'paused';
      run.pauseRequested = false;
      run.pauseReason = reason;
      return totals();
    },

    async markRunCancelled(): Promise<WorkflowRunTotalsSnapshot> {
      for (const step of steps) {
        if (step.status === 'pending' || step.status === 'running') {
          step.status = 'skipped';
        }
      }
      run.status = 'cancelled';
      run.cancelRequested = true;
      run.finishedAt = new Date(0).toISOString();
      return totals();
    },

    async markRunFinished(
      _runId: string,
      status: 'completed' | 'failed',
      error?: { code: ApiErrorCode; message: string } | null,
    ): Promise<WorkflowRunTotalsSnapshot> {
      recompute();
      run.status = status;
      run.finishedAt = new Date(0).toISOString();
      run.errorCode = error?.code ?? null;
      run.errorMessage = error?.message ?? null;
      return totals();
    },

    async markStepRunning(stepId: string, stage: WorkflowStepStage): Promise<void> {
      const step = findStep(stepId);
      step.status = 'running';
      step.stage = stage;
    },

    async updateStepStage(
      stepId: string,
      stage: WorkflowStepStage,
      meta?: { reworkCount?: number; criticScore?: number | null },
    ): Promise<void> {
      const step = findStep(stepId);
      step.stage = stage;
      if (meta?.reworkCount !== undefined) step.reworkCount = meta.reworkCount;
      if (meta?.criticScore !== undefined) step.criticScore = meta.criticScore;
    },

    async markStepCompleted(
      _runId: string,
      stepId: string,
      data: StepCompletionData,
    ): Promise<WorkflowRunTotalsSnapshot> {
      const step = findStep(stepId);
      step.status = 'completed';
      step.stage = 'done';
      step.reworkCount = data.reworkCount;
      step.criticScore = data.criticScore;
      step.backupRevisionId = data.backupRevisionId;
      if (data.blueprint !== undefined) step.blueprint = data.blueprint;
      if (data.deslopReport !== undefined) step.deslopReport = data.deslopReport;
      if (data.auditReport !== undefined) step.auditReport = data.auditReport;
      run.spentCostUsd += data.estimatedCostUsd;
      run.totalInputTokens += data.inputTokens;
      run.totalOutputTokens += data.outputTokens;
      recompute();
      return totals();
    },

    async markStepBlueprintReady(
      _runId: string,
      stepId: string,
      data: StepBlueprintReadyData,
    ): Promise<WorkflowRunTotalsSnapshot> {
      const step = findStep(stepId);
      step.status = 'pending';
      step.stage = 'blueprint_ready';
      step.blueprint = data.blueprint;
      run.spentCostUsd += data.estimatedCostUsd;
      run.totalInputTokens += data.inputTokens;
      run.totalOutputTokens += data.outputTokens;
      recompute();
      return totals();
    },

    async markRunAwaitingApproval(): Promise<WorkflowRunTotalsSnapshot> {
      run.status = 'awaiting_approval';
      run.pauseRequested = false;
      run.pauseReason = null;
      recompute();
      return totals();
    },

    async markStepFailed(
      _runId: string,
      stepId: string,
      data: StepFailureData,
    ): Promise<WorkflowRunTotalsSnapshot> {
      const step = findStep(stepId);
      step.status = 'failed';
      run.spentCostUsd += data.estimatedCostUsd;
      run.totalInputTokens += data.inputTokens;
      run.totalOutputTokens += data.outputTokens;
      recompute();
      return totals();
    },

    async resetStepToPending(stepId: string, data?: StepResetUsage): Promise<void> {
      const step = findStep(stepId);
      step.status = 'pending';
      step.stage = 'idle';
      step.backupRevisionId = null;
      run.spentCostUsd += data?.estimatedCostUsd ?? 0;
      run.totalInputTokens += data?.inputTokens ?? 0;
      run.totalOutputTokens += data?.outputTokens ?? 0;
    },

    async loadChapterContextData(
      bookId: string,
      chapterId: string,
      options?: { readonly referenceBlueprintId?: string | null },
    ): Promise<ChapterContextData> {
      order.push(`context:${chapterId}`);
      contextLoads.push({
        bookId,
        chapterId,
        referenceBlueprintId: options?.referenceBlueprintId ?? null,
      });
      const context = contexts[chapterId];
      if (!context) {
        throw new Error(`FakeStore: 未准备章节 ${chapterId} 的上下文`);
      }
      return context;
    },

    async persistChapterWorkflowOutputs(
      input: PersistChapterOutputsInput,
    ): Promise<{ backupRevisionId: string | null }> {
      persistCalls.push(input);
      order.push(`persist:${input.chapterId}`);
      init.onPersist?.(input, contexts);
      return { backupRevisionId: `rev-${input.chapterId}` };
    },
  };

  if (init.supportsMemoryWrites !== false) {
    store.upsertStoryLedgerEntries = async (
      bookId: string,
      chapterId: string,
      chapterTitle: string,
      updates: readonly ParsedLedgerUpdate[],
    ): Promise<number> => {
      ledgerUpserts.push({ bookId, chapterId, chapterTitle, updates });
      order.push(`ledger:${chapterId}`);
      return updates.length;
    };

    store.updateChapterSummaryEmbedding = async (
      chapterId: string,
      embedding: readonly number[],
      modelRef: string,
    ): Promise<void> => {
      embeddingWrites.push({ chapterId, embedding, modelRef });
      order.push(`embedding:${chapterId}`);
    };
  }

  return { store, run, steps, persistCalls, ledgerUpserts, embeddingWrites, contextLoads, order };
}

function createModelResolver(apiKey: string = API_KEY): {
  readonly resolve: (role: AgentRole) => Promise<WorkflowRoleModelInput>;
  readonly calls: AgentRole[];
} {
  const calls: AgentRole[] = [];
  return {
    calls,
    async resolve(role: AgentRole): Promise<WorkflowRoleModelInput> {
      calls.push(role);
      return {
        config: resolvedModelConfigSchema.parse({
          providerId: '77777777-7777-4777-8777-777777777777',
          providerName: 'unit-test-provider',
          protocol: 'openai-compatible',
          baseUrl: 'https://api.example.com/v1',
          apiKey,
          modelId: 'unit-test-model',
          displayName: 'Unit Test Model',
          inputPricePer1m: 0.1,
          outputPricePer1m: 0.2,
        }),
        temperature: 0.7,
        maxOutputTokens: 2048,
      };
    },
  };
}

function createRuntime(
  handler: (
    input: BatchChapterWorkflowInput,
    hooks: BatchChapterWorkflowHooks,
  ) => Promise<BatchChapterWorkflowResult>,
): WorkflowJobRuntime & { readonly calls: BatchChapterWorkflowInput[] } {
  const calls: BatchChapterWorkflowInput[] = [];
  return {
    calls,
    async runBatchChapterWorkflow(input, hooks = {}) {
      calls.push(input);
      return handler(input, hooks);
    },
  };
}

function createResult(
  input: BatchChapterWorkflowInput,
  overrides: Partial<BatchChapterWorkflowResult> = {},
): BatchChapterWorkflowResult {
  return {
    workflowId: BATCH_CHAPTER_WORKFLOW_ID,
    mastraRunId: `mastra-run-${input.chapter.id}`,
    stoppedReason: null,
    plannedOutline: `细纲-${input.chapter.title}`,
    contentText: `正文-${input.chapter.title}`,
    outputWordCount: 1200,
    reworkCount: 1,
    criticReview: {
      score: 88,
      passed: true,
      summary: '节奏紧凑，人物口吻统一。',
      issues: ['第 3 段略显拖沓'],
      reworkGuidance: '压缩第 3 段',
    },
    extractedSummary: {
      summary: `摘要-${input.chapter.title}`,
      keyEvents: ['主角登场'],
      charactersPresent: ['主角'],
    },
    inputTokens: 100,
    outputTokens: 200,
    estimatedCostUsd: 0.01,
    plannedBlueprint: null,
    deslopReport: null,
    auditReport: null,
    ledgerUpdates: [],
    ...overrides,
  };
}

function createEventCollector(): {
  readonly events: WorkflowEvent[];
  readonly publishEvent: WorkflowEventPublisher;
} {
  const events: WorkflowEvent[] = [];
  return {
    events,
    async publishEvent(payload) {
      const parsed = workflowEventSchema.parse(payload);
      events.push(parsed);
      return parsed;
    },
  };
}

function createProcessor(
  store: WorkflowStore,
  runtime: WorkflowJobRuntime,
  publishEvent: WorkflowEventPublisher,
  resolver = createModelResolver(),
  memory: {
    readonly resolveEmbeddingModel?: () => Promise<ResolvedModelConfig | null>;
    readonly embedText?: (params: WorkflowEmbedTextParams) => Promise<{
      readonly embedding: readonly number[];
      readonly modelRef: string;
      readonly inputTokens: number;
      readonly estimatedCostUsd: number;
    }>;
  } = {},
): { readonly processor: WorkflowJobProcessor; readonly resolver: ReturnType<typeof createModelResolver> } {
  return {
    resolver,
    processor: createWorkflowJobProcessor({
      store,
      runtime,
      resolveRoleModel: resolver.resolve,
      ...(memory.resolveEmbeddingModel === undefined
        ? {}
        : { resolveEmbeddingModel: memory.resolveEmbeddingModel }),
      ...(memory.embedText === undefined ? {} : { embedText: memory.embedText }),
      publishEvent,
      logger: silentWorkerLogger,
    }),
  };
}

const CONTEXT = {
  jobId: 'workflow-job-1',
  attemptsMade: 0,
  maxAttempts: 1,
  data: { runId: RUN_ID },
};
/* -------------------------------------------------------------------------- */
/*                                  测试用例                                   */
/* -------------------------------------------------------------------------- */

describe('createWorkflowJobProcessor', () => {
  it('多章 full_pipeline 串行跑通：逐章落盘、留底快照、实时事件完整', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章 初入江湖'),
      [CH2_ID]: createContext(CH2_ID, '第2章 风云再起'),
    };
    const fake = createFakeStore({
      run: createRun(),
      steps: [createStep(0), createStep(1)],
      contexts,
      // 模拟「第 1 章落盘后，数据库中的第 2 章上下文立即包含第 1 章正文与摘要」。
      onPersist: (input, map) => {
        if (input.chapterId !== CH1_ID) return;
        map[CH2_ID] = createContext(CH2_ID, '第2章 风云再起', {
          prevChapter: { title: '第1章 初入江湖', contentText: input.contentText ?? '' },
          recentSummaries: [
            {
              chapterTitle: '第1章 初入江湖',
              summary: input.extractedSummary?.summary ?? '',
            },
          ],
        });
      },
    });
    const runtime = createRuntime(async (input, hooks) => {
      await hooks.onStageChange?.('planning');
      await hooks.onStageChange?.('writing');
      await hooks.onStageChange?.('reviewing', { criticScore: 88 });
      await hooks.onStageChange?.('summarizing');
      await hooks.onStageChange?.('done');
      return createResult(input);
    });
    const collector = createEventCollector();
    const { processor, resolver } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result).toMatchObject({
      runId: RUN_ID,
      status: 'completed',
      processedSteps: 2,
      completedSteps: 2,
      failedSteps: 0,
    });
    expect(result.spentCostUsd).toBeCloseTo(0.02, 6);

    // 每章都完整解析 4 个角色模型（showrunner / writer / critic / lorekeeper）
    expect(resolver.calls).toEqual([
      'showrunner',
      'writer',
      'critic',
      'lorekeeper',
      'showrunner',
      'writer',
      'critic',
      'lorekeeper',
    ]);

    // 第 1 章：先留底快照（由 Store 返回 revision id）→ 正文 / 摘要
    expect(fake.persistCalls).toHaveLength(2);
    const first = fake.persistCalls[0];
    expect(first?.chapterId).toBe(CH1_ID);
    expect(first?.plannedOutline).toBe('细纲-第1章 初入江湖');
    expect(first?.contentText).toBe('正文-第1章 初入江湖');
    expect(first?.outputWordCount).toBe(1200);
    expect(first?.enableCritic).toBe(true);
    expect(first?.mode).toBe('full_pipeline');
    expect(first?.extractedSummary?.summary).toBe('摘要-第1章 初入江湖');

    // 第 2 章执行时必然读到最新前情记忆与紧邻上一章正文
    const secondCall = runtime.calls[1];
    expect(secondCall?.chapter.id).toBe(CH2_ID);
    expect(secondCall?.prevChapter?.contentText).toBe('正文-第1章 初入江湖');
    expect(secondCall?.recentSummaries?.[0]?.summary).toBe('摘要-第1章 初入江湖');
    expect(secondCall?.models.showrunner).toBeDefined();
    expect(secondCall?.budget).toEqual({ maxCostUsd: 5, spentCostUsd: 0.01 });

    // 落盘顺序：第 1 章先落盘，才可能加载第 2 章上下文
    expect(fake.order.indexOf(`persist:${CH1_ID}`)).toBeGreaterThan(-1);
    expect(fake.order.indexOf(`persist:${CH1_ID}`)).toBeLessThan(
      fake.order.indexOf(`context:${CH2_ID}`),
    );

    // 步骤状态与留底快照 ID 已落盘
    expect(fake.steps.map((step) => step.status)).toEqual(['completed', 'completed']);
    expect(fake.steps.map((step) => step.backupRevisionId)).toEqual([
      `rev-${CH1_ID}`,
      `rev-${CH2_ID}`,
    ]);

    // 事件：running → step_updated（多帧）→ completed
    const types = collector.events.map((event) => event.type);
    expect(types[0]).toBe('workflow.running');
    expect(types.at(-1)).toBe('workflow.completed');
    expect(types.filter((type) => type === 'workflow.step_updated').length).toBeGreaterThanOrEqual(2);

    const running = collector.events[0];
    expect(running).toMatchObject({ status: 'running', totalSteps: 2, completedSteps: 0 });

    const stepCompleted = collector.events.filter(
      (event) => event.type === 'workflow.step_updated' && event.stepStatus === 'completed',
    );
    expect(stepCompleted).toHaveLength(2);
    expect(stepCompleted[0]).toMatchObject({
      stepId: STEP1_ID,
      chapterId: CH1_ID,
      stepIndex: 0,
      stepStage: 'done',
      criticScore: 88,
    });
    expect(stepCompleted[1]).toMatchObject({
      stepId: STEP2_ID,
      completedSteps: 2,
      spentCostUsd: 0.02,
    });

    const completed = collector.events.at(-1);
    expect(completed).toMatchObject({
      type: 'workflow.completed',
      status: 'completed',
      completedSteps: 2,
      failedSteps: 0,
    });

    // 阶段事件中继：每一步的阶段流转都被广播
    const stages = collector.events
      .filter((event) => event.type === 'workflow.step_updated')
      .map((event) => event.stepStage);
    expect(stages).toContain('planning');
    expect(stages).toContain('writing');
    expect(stages).toContain('reviewing');
    expect(stages).toContain('summarizing');
  });

  it('累计费用触及 maxCostUsd：下一章开跑前自动熔断为 paused(BUDGET_EXCEEDED)', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ maxCostUsd: 0.01 }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, { estimatedCostUsd: 0.01 }),
    );
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('paused');
    expect(result.processedSteps).toBe(1);
    expect(runtime.calls).toHaveLength(1);
    expect(fake.persistCalls).toHaveLength(1);
    expect(fake.run.pauseReason).toBe('BUDGET_EXCEEDED');
    expect(fake.steps[0]?.status).toBe('completed');
    // 第 2 章保持 pending，供上调预算后续跑
    expect(fake.steps[1]?.status).toBe('pending');

    const paused = collector.events.at(-1);
    expect(paused).toMatchObject({
      type: 'workflow.paused',
      status: 'paused',
      pauseReason: 'BUDGET_EXCEEDED',
      completedSteps: 1,
    });
    expect(collector.events.some((event) => event.type === 'workflow.completed')).toBe(false);
  });

  it('网关抛出 BudgetExceededError：步骤回滚 pending、批次暂停且不抛给 BullMQ 重试', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ maxCostUsd: 5 }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => {
      if (input.chapter.id === CH2_ID) {
        throw new BudgetExceededError({
          runId: RUN_ID,
          maxCostUsd: 5,
          spentCostUsd: 5.01,
        });
      }
      return createResult(input);
    });
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('paused');
    expect(result.processedSteps).toBe(1);
    expect(fake.run.pauseReason).toBe('BUDGET_EXCEEDED');
    expect(fake.steps[0]?.status).toBe('completed');
    expect(fake.steps[1]?.status).toBe('pending');
    expect(fake.steps[1]?.stage).toBe('idle');
    expect(fake.persistCalls).toHaveLength(1);
    // 步内熔断前已产生的增量费用必须回记到批次账本，避免未上调预算就再次续跑重复扣费
    expect(fake.run.spentCostUsd).toBeCloseTo(5.01, 6);
    expect(result.spentCostUsd).toBeCloseTo(5.01, 6);

    const paused = collector.events.at(-1);
    expect(paused).toMatchObject({
      type: 'workflow.paused',
      pauseReason: 'BUDGET_EXCEEDED',
      errorCode: API_ERROR_CODES.BUDGET_EXCEEDED,
    });
  });

  it('断点续跑：跳过已完成章节，仅执行剩余 pending 章节', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ status: 'paused', completedSteps: 1, spentCostUsd: 0.01 }),
      steps: [
        createStep(0, { status: 'completed', stage: 'done', backupRevisionId: `rev-${CH1_ID}` }),
        createStep(1),
      ],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, { estimatedCostUsd: 0.02 }),
    );
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(runtime.calls).toHaveLength(1);
    expect(runtime.calls[0]?.chapter.id).toBe(CH2_ID);
    expect(fake.persistCalls).toHaveLength(1);
    expect(fake.persistCalls[0]?.chapterId).toBe(CH2_ID);
    expect(result.status).toBe('completed');
    expect(result.completedSteps).toBe(2);
    expect(result.spentCostUsd).toBeCloseTo(0.03, 6);
  });

  it('用户暂停（pauseRequested）：不消耗任何模型调用，安全收敛为 paused(USER_PAUSED)', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ status: 'running', pauseRequested: true }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('paused');
    expect(runtime.calls).toHaveLength(0);
    expect(fake.persistCalls).toHaveLength(0);
    expect(fake.steps.map((step) => step.status)).toEqual(['pending', 'pending']);
    expect(fake.run.pauseReason).toBe('USER_PAUSED');
    expect(collector.events.at(-1)).toMatchObject({
      type: 'workflow.paused',
      pauseReason: 'USER_PAUSED',
    });
  });

  it('用户取消（cancelRequested）：剩余步骤置 skipped，批次收敛为 cancelled', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ status: 'running', cancelRequested: true }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('cancelled');
    expect(runtime.calls).toHaveLength(0);
    expect(fake.persistCalls).toHaveLength(0);
    expect(fake.steps.map((step) => step.status)).toEqual(['skipped', 'skipped']);
    expect(collector.events.at(-1)).toMatchObject({ type: 'workflow.cancelled' });
  });

  it('执行中暂停（工作流返回 paused）：步骤回滚 pending 且部分用量累加到批次账本', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ status: 'running' }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input, hooks) => {
      await hooks.onStageChange?.('writing');
      fake.run.pauseRequested = true;
      const decision = await hooks.shouldStop?.();
      expect(decision).toBe('pause');
      return createResult(input, {
        stoppedReason: 'paused',
        contentText: null,
        plannedOutline: null,
        extractedSummary: null,
        outputWordCount: 0,
        inputTokens: 40,
        outputTokens: 60,
        estimatedCostUsd: 0.004,
      });
    });
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('paused');
    expect(fake.persistCalls).toHaveLength(0);
    expect(fake.steps[0]?.status).toBe('pending');
    expect(fake.steps[0]?.stage).toBe('idle');
    expect(fake.run.pauseReason).toBe('USER_PAUSED');
    // 已产生的部分费用绝不漏算
    expect(fake.run.spentCostUsd).toBeCloseTo(0.004, 6);
    expect(fake.run.totalInputTokens).toBe(40);
    expect(fake.run.totalOutputTokens).toBe(60);
    expect(collector.events.at(-1)).toMatchObject({
      type: 'workflow.paused',
      pauseReason: 'USER_PAUSED',
    });
  });

  it('单步上游异常：错误脱敏（绝不含明文 apiKey），保留前序已完成章节', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun(),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => {
      if (input.chapter.id === CH2_ID) {
        throw new ModelGatewayError(
          `401 Unauthorized: invalid api key ${API_KEY} for upstream.`,
          { category: 'PROVIDER_AUTH_ERROR', statusCode: 401 },
        );
      }
      return createResult(input);
    });
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('failed');
    expect(result.processedSteps).toBe(1);
    expect(result.completedSteps).toBe(1);
    expect(result.failedSteps).toBe(1);

    // 前序章节成果完整保留
    expect(fake.persistCalls).toHaveLength(1);
    expect(fake.steps[0]?.status).toBe('completed');
    expect(fake.steps[1]?.status).toBe('failed');

    // 错误码 / 错误摘要均脱敏
    expect(fake.run.errorCode).toBe(API_ERROR_CODES.UPSTREAM_AUTH_ERROR);
    expect(fake.run.errorMessage).toContain('[REDACTED]');
    expect(fake.run.errorMessage).not.toContain(API_KEY);

    const failedEvent = collector.events.at(-1);
    expect(failedEvent).toMatchObject({
      type: 'workflow.failed',
      status: 'failed',
      errorCode: API_ERROR_CODES.UPSTREAM_AUTH_ERROR,
      completedSteps: 1,
      failedSteps: 1,
    });
    expect(failedEvent?.errorMessage).not.toContain(API_KEY);
    expect(JSON.stringify(collector.events)).not.toContain(API_KEY);
    expect(JSON.stringify(fake.persistCalls)).not.toContain(API_KEY);
  });

  it('批次已处于终态（completed / cancelled）时安全返回，不再推进', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
    };
    const fake = createFakeStore({
      run: createRun({ status: 'completed', completedSteps: 2 }),
      steps: [
        createStep(0, { status: 'completed' }),
        createStep(1, { status: 'completed' }),
      ],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(result.processedSteps).toBe(0);
    expect(runtime.calls).toHaveLength(0);
    expect(collector.events).toHaveLength(0);
  });

  it('任务负载非法时抛出脱敏的 VALIDATION_ERROR', async () => {
    const fake = createFakeStore({
      run: createRun(),
      steps: [createStep(0)],
      contexts: {},
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    await expect(processor({ ...CONTEXT, data: { runId: 'not-a-uuid' } })).rejects.toMatchObject({
      code: API_ERROR_CODES.VALIDATION_ERROR,
    });
  });

  it('作品已绑定拆书蓝图时，逐章透传 referenceBlueprint 至单章工作流', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章', {
        referenceBlueprint: REFERENCE_BLUEPRINT_FIXTURE,
      }),
      [CH2_ID]: createContext(CH2_ID, '第2章', {
        referenceBlueprint: REFERENCE_BLUEPRINT_FIXTURE,
      }),
    };
    const fake = createFakeStore({
      run: createRun(),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    await processor(CONTEXT);

    expect(runtime.calls).toHaveLength(2);
    for (const call of runtime.calls) {
      // showrunner 拆细纲与 writer 成文共用同一份蓝图（同一节奏 / 文风约束）
      expect(call.referenceBlueprint).toEqual(REFERENCE_BLUEPRINT_FIXTURE);
      expect(call.referenceBlueprint?.blueprint.styleDna.forbiddenCliches).toEqual([
        '倒吸一口凉气',
        '眼中闪过一丝精芒',
      ]);
    }
  });

  it('作品未绑定拆书蓝图（字段省略）时向工作流传入 null，行为与既有流水线一致', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章', { referenceBlueprint: null }),
    };
    const fake = createFakeStore({
      run: createRun(),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    await processor(CONTEXT);

    expect(runtime.calls).toHaveLength(2);
    expect(runtime.calls[0]?.referenceBlueprint).toBeNull();
    expect(runtime.calls[1]?.referenceBlueprint).toBeNull();
  });

  it('blueprint_hitl Phase A：仅调 showrunner 生成全批蓝图、不写正文并收敛为 awaiting_approval', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章 初入江湖'),
      [CH2_ID]: createContext(CH2_ID, '第2章 风云再起'),
    };
    const fake = createFakeStore({
      run: createRun({ template: 'blueprint_hitl' }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        plannedOutline: `蓝图细纲-${input.chapter.title}`,
        plannedBlueprint: BLUEPRINT_FIXTURE,
        contentText: null,
        outputWordCount: 0,
        reworkCount: 0,
        criticReview: null,
        extractedSummary: null,
      }),
    );
    const collector = createEventCollector();
    const { processor, resolver } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('awaiting_approval');
    expect(result.processedSteps).toBe(2);
    expect(fake.run.status).toBe('awaiting_approval');
    // 全批只花一次 showrunner 调用，绝不解析 / 调用 writer / critic / lorekeeper
    expect(resolver.calls).toEqual(['showrunner', 'showrunner']);
    expect(runtime.calls).toHaveLength(2);
    for (const call of runtime.calls) {
      expect(call.phase).toBe('blueprint_only');
      expect(call.approvedBlueprint).toBeNull();
    }

    // 绝不写入正文：仅落盘蓝图细纲
    expect(fake.persistCalls).toHaveLength(2);
    for (const call of fake.persistCalls) {
      expect(call.contentText).toBeNull();
      expect(call.outputWordCount).toBe(0);
      expect(call.extractedSummary).toBeNull();
    }

    // 步骤回到 pending + blueprint_ready，蓝图已落盘等待人工审核
    expect(fake.steps.map((step) => step.status)).toEqual(['pending', 'pending']);
    expect(fake.steps.map((step) => step.stage)).toEqual(['blueprint_ready', 'blueprint_ready']);
    expect(fake.steps.map((step) => step.blueprint)).toEqual([
      BLUEPRINT_FIXTURE,
      BLUEPRINT_FIXTURE,
    ]);
    expect(fake.run.spentCostUsd).toBeCloseTo(0.02, 6);
    expect(fake.run.totalInputTokens).toBe(200);
    expect(fake.run.totalOutputTokens).toBe(400);

    const types = collector.events.map((event) => event.type);
    expect(types[0]).toBe('workflow.running');
    expect(types.at(-1)).toBe('workflow.awaiting_approval');
    expect(types).not.toContain('workflow.completed');

    const blueprintEvents = collector.events.filter(
      (event) => event.type === 'workflow.step_updated' && event.stepStage === 'blueprint_ready',
    );
    expect(blueprintEvents).toHaveLength(2);
    expect(blueprintEvents[0]).toMatchObject({
      stepId: STEP1_ID,
      chapterId: CH1_ID,
      stepStatus: 'pending',
      stepStage: 'blueprint_ready',
    });
    expect(blueprintEvents.at(-1)).toMatchObject({
      status: 'running',
      spentCostUsd: 0.02,
    });
  });

  it('blueprint_hitl Phase A 断点续跑：已有蓝图的章节绝不重拆（保留作者在线编辑结果）', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章 初入江湖'),
      [CH2_ID]: createContext(CH2_ID, '第2章 风云再起'),
    };
    const fake = createFakeStore({
      run: createRun({ template: 'blueprint_hitl', status: 'running' }),
      steps: [
        createStep(0, { stage: 'blueprint_ready', blueprint: EDITED_BLUEPRINT_FIXTURE }),
        createStep(1),
      ],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        plannedBlueprint: BLUEPRINT_FIXTURE,
        contentText: null,
        outputWordCount: 0,
        criticReview: null,
        extractedSummary: null,
      }),
    );
    const collector = createEventCollector();
    const { processor, resolver } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    // 第 1 章（已有作者修改后的蓝图）完全不被调用
    expect(runtime.calls).toHaveLength(1);
    expect(runtime.calls[0]?.chapter.id).toBe(CH2_ID);
    expect(resolver.calls).toEqual(['showrunner']);
    expect(fake.steps[0]?.blueprint).toEqual(EDITED_BLUEPRINT_FIXTURE);
    expect(fake.steps[1]?.blueprint).toEqual(BLUEPRINT_FIXTURE);
    expect(fake.steps.map((step) => step.stage)).toEqual(['blueprint_ready', 'blueprint_ready']);
    expect(result.status).toBe('awaiting_approval');
  });

  it('blueprint_hitl Phase B：跳过 showrunner，按作者修改后的蓝图成文并完成批次', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章 初入江湖'),
      [CH2_ID]: createContext(CH2_ID, '第2章 风云再起'),
    };
    const fake = createFakeStore({
      run: createRun({
        template: 'blueprint_hitl',
        blueprintApproved: true,
        approvedAt: '2024-01-02T00:00:00.000Z',
      }),
      steps: [
        createStep(0, { stage: 'blueprint_ready', blueprint: EDITED_BLUEPRINT_FIXTURE }),
        createStep(1, { stage: 'blueprint_ready', blueprint: EDITED_BLUEPRINT_FIXTURE }),
      ],
      contexts,
    });
    // Phase B 不应重新规划：工作流不回填 plannedBlueprint，Worker 必须保留已批准蓝图
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor, resolver } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(result.processedSteps).toBe(2);
    // Phase B 不解析 showrunner（与 POST /approve 校验一致）
    expect(resolver.calls).toEqual(['writer', 'critic', 'lorekeeper', 'writer', 'critic', 'lorekeeper']);
    expect(runtime.calls).toHaveLength(2);
    for (const call of runtime.calls) {
      expect(call.phase).toBe('draft_from_blueprint');
      expect(call.approvedBlueprint).toEqual(EDITED_BLUEPRINT_FIXTURE);
      expect(call.models.showrunner).toBeUndefined();
    }

    // 严格按确认蓝图写正文
    expect(fake.persistCalls).toHaveLength(2);
    expect(fake.persistCalls[0]?.contentText).toBe('正文-第1章 初入江湖');
    expect(fake.persistCalls[1]?.contentText).toBe('正文-第2章 风云再起');

    // 作者修改后的蓝图被完整保留（绝不被 Phase B 覆盖为空）
    expect(fake.steps.map((step) => step.status)).toEqual(['completed', 'completed']);
    expect(fake.steps.map((step) => step.blueprint)).toEqual([
      EDITED_BLUEPRINT_FIXTURE,
      EDITED_BLUEPRINT_FIXTURE,
    ]);
    expect(collector.events.at(-1)).toMatchObject({
      type: 'workflow.completed',
      status: 'completed',
      completedSteps: 2,
    });
  });

  it('deconstruct_imitate：按 config.referenceBlueprintId 覆盖作品默认蓝图并透传分段数', async () => {
    const explicitBlueprintId = '88888888-8888-4888-8888-888888888888';
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章', {
        referenceBlueprint: REFERENCE_BLUEPRINT_FIXTURE,
      }),
      [CH2_ID]: createContext(CH2_ID, '第2章', {
        referenceBlueprint: REFERENCE_BLUEPRINT_FIXTURE,
      }),
    };
    const fake = createFakeStore({
      run: createRun({
        config: workflowRunConfigSchema.parse({
          template: 'deconstruct_imitate',
          referenceBlueprintId: explicitBlueprintId,
          segmentCount: 4,
        }),
      }),
      steps: [createStep(0), createStep(1)],
      contexts,
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    await processor(CONTEXT);

    // 每章上下文装载都必须携带批次指定的蓝图 ID（覆盖作品默认绑定）
    expect(fake.contextLoads).toEqual([
      { bookId: BOOK_ID, chapterId: CH1_ID, referenceBlueprintId: explicitBlueprintId },
      { bookId: BOOK_ID, chapterId: CH2_ID, referenceBlueprintId: explicitBlueprintId },
    ]);
    expect(runtime.calls).toHaveLength(2);
    for (const call of runtime.calls) {
      expect(call.phase).toBe('full');
      expect(call.approvedBlueprint).toBeNull();
      expect(call.referenceBlueprint).toEqual(REFERENCE_BLUEPRINT_FIXTURE);
      expect(call.config.segmentCount).toBe(4);
    }
  });

  it('viral_deslop：单章完成后将去 AI 味对比报告与蓝图一并落盘', async () => {
    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
    };
    const fake = createFakeStore({
      run: createRun({
        config: workflowRunConfigSchema.parse({ template: 'viral_deslop', enableDeslop: true }),
        totalSteps: 1,
      }),
      steps: [createStep(0)],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        plannedBlueprint: BLUEPRINT_FIXTURE,
        deslopReport: DESLOP_REPORT_FIXTURE,
      }),
    );
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(runtime.calls[0]?.phase).toBe('full');
    expect(fake.steps[0]?.deslopReport).toEqual(DESLOP_REPORT_FIXTURE);
    expect(fake.steps[0]?.blueprint).toEqual(BLUEPRINT_FIXTURE);
  });

  it('批次处于 awaiting_approval 审核门禁时重复投递被安全跳过', async () => {    const contexts: Record<string, ChapterContextData> = {
      [CH1_ID]: createContext(CH1_ID, '第1章'),
      [CH2_ID]: createContext(CH2_ID, '第2章'),
    };
    const fake = createFakeStore({
      run: createRun({ template: 'blueprint_hitl', status: 'awaiting_approval' }),
      steps: [
        createStep(0, { stage: 'blueprint_ready', blueprint: BLUEPRINT_FIXTURE }),
        createStep(1, { stage: 'blueprint_ready', blueprint: BLUEPRINT_FIXTURE }),
      ],
      contexts,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, { plannedBlueprint: BLUEPRINT_FIXTURE }),
    );
    const collector = createEventCollector();
    const { processor } = createProcessor(fake.store, runtime, collector.publishEvent);

    const result = await processor(CONTEXT);

    expect(result.status).toBe('awaiting_approval');
    expect(result.processedSteps).toBe(0);
    expect(runtime.calls).toHaveLength(0);
    expect(fake.persistCalls).toHaveLength(0);
    expect(collector.events).toHaveLength(0);
  });
});

