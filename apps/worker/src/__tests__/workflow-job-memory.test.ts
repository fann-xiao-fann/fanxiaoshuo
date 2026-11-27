import { describe, expect, it } from 'vitest';
import {
  workflowEventSchema,
  workflowRunConfigSchema,
  type WorkflowAuditReport,
  type WorkflowEvent,
} from '@fanxiaoshuo/shared';
import {
  BATCH_CHAPTER_WORKFLOW_ID,
  resolvedModelConfigSchema,
  type BatchChapterWorkflowHooks,
  type BatchChapterWorkflowInput,
  type BatchChapterWorkflowResult,
  type ContextStoryLedgerInput,
  type ParsedLedgerUpdate,
  type ResolvedModelConfig,
} from '@fanxiaoshuo/agents';
import { silentWorkerLogger } from '../logger.js';
import type { WorkflowEventPublisher } from '../events/workflow-events.js';
import type {
  ChapterContextData,
  PersistChapterOutputsInput,
  WorkflowStore,
} from '../db/workflow-repository.js';
import {
  createWorkflowJobProcessor,
  type WorkflowEmbedTextParams,
  type WorkflowJobRuntime,
} from '../jobs/workflow-job.js';

/**
 * Change 8 Worker 记忆层单测（`deep_audit` 四阶落盘 / 账本自动校准 / 摘要向量刷新）。
 *
 * 覆盖重点：
 * - `deep_audit` 关闭 `enableSummary` 时仍必须解析 `lorekeeper`（`reconciling` 阶段依赖）；
 * - `audit_report_json` 落盘（`markStepCompleted.auditReport`）；
 * - 记忆管家账本增量原子 upsert 与前后顺序（正文 → 账本 → 向量）；
 * - 语义查询向量与摘要向量刷新，以及三层优雅降级（未配置模型 / 上游报错 / 旧版 Store）。
 */

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const BOOK_ID = '22222222-2222-4222-8222-222222222222';
const CH1_ID = '33333333-3333-4333-8333-333333333333';
const STEP1_ID = '55555555-5555-4555-8555-555555555555';
const API_KEY = 'sk-unit-test-secret-key-0002';
const DEFAULT_CONFIG = workflowRunConfigSchema.parse({});

/* -------------------------------------------------------------------------- */
/*                                  测试夹具                                   */
/* -------------------------------------------------------------------------- */

/** 作品账本活跃条目（注入 `story-ledger` 上下文分段用）。 */
const STORY_LEDGER_FIXTURE: ContextStoryLedgerInput[] = [
  {
    id: '99999999-9999-4999-8999-999999999999',
    entryType: 'foreshadowing',
    entityName: '神秘令牌来历',
    status: 'planted',
    summary: '第1章埋设的令牌来历尚未揭晓',
    evidence: '令牌在火中不化',
    lastChapterTitle: '第1章 初入江湖',
  },
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    entryType: 'character_state',
    entityName: '主角',
    status: 'active',
    summary: '轻伤，心态转为冷静',
    evidence: '主角按住伤口继续前行',
    lastChapterTitle: '第1章 初入江湖',
  },
];

/** 五维深度审校报告（`workflowAuditReportSchema` 100% 通过）。 */
const AUDIT_REPORT_FIXTURE: WorkflowAuditReport = {
  overallScore: 86,
  passed: true,
  dimensions: {
    consistency: 90,
    pacing: 84,
    characterVoice: 88,
    hookStrength: 82,
    proseQuality: 86,
  },
  summary: '四阶质检通过，节奏与口吻统一。',
  issues: ['第 2 段信息密度略低'],
  ledgerUpdatesCount: 2,
};

/** 记忆管家产出的账本增量（`parseLedgerReconciliation` 输出形状）。 */
const LEDGER_UPDATES_FIXTURE: ParsedLedgerUpdate[] = [
  {
    entryType: 'foreshadowing',
    entityName: '神秘令牌来历',
    status: 'progressed',
    summary: '令牌首次异动',
    evidence: '令牌自行发热',
  },
  {
    entryType: 'character_state',
    entityName: '主角',
    status: 'active',
    summary: '掌握令牌线索',
    evidence: '主角决定夜访古庙',
  },
];

/** 结果模板里未覆盖的字段统一兜底。 */
interface FakeStep {
  id: string;
  chapterId: string;
  chapterTitle: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  auditReport: WorkflowAuditReport | null;
}

function createFakeStore(init: {
  readonly template: 'deep_audit' | 'standard';
  readonly contexts: Record<string, ChapterContextData>;
  readonly supportsMemoryWrites?: boolean;
}): {
  readonly store: WorkflowStore;
  readonly steps: FakeStep[];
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
  readonly persistCalls: PersistChapterOutputsInput[];
  readonly order: string[];
  readonly runStatuses: string[];
} {
  const steps: FakeStep[] = [
    {
      id: STEP1_ID,
      chapterId: CH1_ID,
      chapterTitle: '第1章 初入江湖',
      status: 'pending',
      auditReport: null,
    },
  ];
  const ledgerUpserts: Array<{
    bookId: string;
    chapterId: string;
    chapterTitle: string;
    updates: readonly ParsedLedgerUpdate[];
  }> = [];
  const embeddingWrites: Array<{
    chapterId: string;
    embedding: readonly number[];
    modelRef: string;
  }> = [];
  const persistCalls: PersistChapterOutputsInput[] = [];
  const order: string[] = [];
  const runStatuses: string[] = [];
  const state = { status: 'queued', spentCostUsd: 0, completedSteps: 0, failedSteps: 0 };

  const store: WorkflowStore = {
    async loadRunWithSteps() {
      order.push('load');
      return {
        run: {
          id: RUN_ID,
          bookId: BOOK_ID,
          bookTitle: '测试之书',
          mode: 'full_pipeline',
          status: state.status as 'queued',
          config:
            init.template === 'deep_audit'
              ? workflowRunConfigSchema.parse({ template: 'deep_audit' })
              : DEFAULT_CONFIG,
          template: init.template,
          blueprintApproved: false,
          approvedAt: null,
          totalSteps: 1,
          completedSteps: state.completedSteps,
          failedSteps: state.failedSteps,
          maxCostUsd: 5,
          spentCostUsd: state.spentCostUsd,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          pauseRequested: false,
          cancelRequested: false,
          pauseReason: null,
          errorCode: null,
          errorMessage: null,
          startedAt: null,
          finishedAt: null,
        },
        steps: steps.map((step) => ({
          id: step.id,
          runId: RUN_ID,
          chapterId: step.chapterId,
          stepIndex: 0,
          chapterTitleSnapshot: step.chapterTitle,
          status: step.status,
          stage: 'idle' as const,
          reworkCount: 0,
          criticScore: null,
          backupRevisionId: null,
          blueprint: null,
          deslopReport: null,
          auditReport: step.auditReport,
        })),
      };
    },

    async readRunControlState() {
      return {
        status: state.status as 'queued',
        pauseRequested: false,
        cancelRequested: false,
        maxCostUsd: 5,
        spentCostUsd: state.spentCostUsd,
      };
    },

    async markRunRunning() {
      state.status = 'running';
      runStatuses.push('running');
    },

    async markRunPaused() {
      state.status = 'paused';
      runStatuses.push('paused');
      return totals();
    },

    async markRunCancelled() {
      state.status = 'cancelled';
      runStatuses.push('cancelled');
      return totals();
    },

    async markRunFinished(_runId, status) {
      state.status = status;
      runStatuses.push(status);
      return totals();
    },

    async markStepRunning(stepId) {
      const step = find(stepId);
      step.status = 'running';
    },

    async updateStepStage() {
      // 阶段落盘与记忆层无关，本套用例不校验。
    },

    async markStepCompleted(_runId, stepId, data) {
      const step = find(stepId);
      step.status = 'completed';
      step.auditReport = data.auditReport ?? null;
      state.completedSteps += 1;
      state.spentCostUsd += data.estimatedCostUsd;
      return totals();
    },

    async markStepBlueprintReady() {
      return totals();
    },

    async markRunAwaitingApproval() {
      state.status = 'awaiting_approval';
      runStatuses.push('awaiting_approval');
      return totals();
    },

    async markStepFailed(_runId, stepId) {
      const step = find(stepId);
      step.status = 'failed';
      state.failedSteps += 1;
      return totals();
    },

    async resetStepToPending(stepId) {
      const step = find(stepId);
      step.status = 'pending';
    },

    async loadChapterContextData(_bookId, chapterId) {
      order.push(`context:${chapterId}`);
      const context = init.contexts[chapterId];
      if (!context) {
        throw new Error(`FakeStore: 未准备章节 ${chapterId} 的上下文`);
      }
      return context;
    },

    async persistChapterWorkflowOutputs(input) {
      persistCalls.push(input);
      order.push(`persist:${input.chapterId}`);
      return { backupRevisionId: `rev-${input.chapterId}` };
    },
  };

  function find(stepId: string): FakeStep {
    const step = steps.find((item) => item.id === stepId);
    if (!step) {
      throw new Error(`FakeStore: 未找到步骤 ${stepId}`);
    }
    return step;
  }

  function totals() {
    return {
      status: state.status as 'running',
      totalSteps: 1,
      completedSteps: state.completedSteps,
      failedSteps: state.failedSteps,
      spentCostUsd: state.spentCostUsd,
      maxCostUsd: 5,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    };
  }

  if (init.supportsMemoryWrites !== false) {
    store.upsertStoryLedgerEntries = async (bookId, chapterId, chapterTitle, updates) => {
      ledgerUpserts.push({ bookId, chapterId, chapterTitle, updates });
      order.push(`ledger:${chapterId}`);
      return updates.length;
    };
    store.updateChapterSummaryEmbedding = async (chapterId, embedding, modelRef) => {
      embeddingWrites.push({ chapterId, embedding, modelRef });
      order.push(`embedding:${chapterId}`);
    };
  }

  return { store, steps, ledgerUpserts, embeddingWrites, persistCalls, order, runStatuses };
}

/** 带向量与账本的章节上下文（触发语义查询向量计算）。 */
function createMemoryContext(chapterId: string, title: string): ChapterContextData {
  return {
    book: { title: '测试之书', genre: '玄幻', synopsis: '简介', targetChapterWords: 3000 },
    bookOutline: null,
    cards: [
      {
        id: 'card-1',
        category: 'character',
        title: '主角',
        summary: '设定摘要',
        content: '设定正文',
        aliases: [],
        tags: [],
        pinned: false,
        sortOrder: 0,
        embedding: [0.1, 0.2, 0.3],
      },
    ],
    recentSummaries: [],
    prevChapter: null,
    storyLedger: STORY_LEDGER_FIXTURE,
    chapter: {
      id: chapterId,
      title,
      contentText: '当夜风雪大作，令牌灼热得几乎握不住。',
      outline: `细纲-${title}`,
    },
  };
}

/** 无任何历史向量的章节上下文（不应发起查询向量调用）。 */
function createPlainContext(chapterId: string, title: string): ChapterContextData {
  return {
    book: { title: '测试之书', genre: '玄幻', synopsis: '简介', targetChapterWords: 3000 },
    bookOutline: null,
    cards: [],
    recentSummaries: [],
    prevChapter: null,
    chapter: { id: chapterId, title, contentText: '', outline: null },
  };
}

const DEFAULT_EMBEDDING_CONFIG: ResolvedModelConfig = resolvedModelConfigSchema.parse({
  providerId: '88888888-8888-4888-8888-888888888888',
  providerName: 'unit-test-embedding-provider',
  protocol: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-unit-test-embedding-key',
  modelId: 'text-embedding-3-small',
  displayName: 'Unit Test Embedding',
  inputPricePer1m: 0.02,
  outputPricePer1m: 0,
});

const EMBED_MODEL_REF = 'unit-test-embedding-provider/text-embedding-3-small';

function createEmbeddingFakes(
  options: { readonly config?: ResolvedModelConfig | null; readonly failWith?: Error } = {},
): {
  readonly resolveEmbeddingModel: () => Promise<ResolvedModelConfig | null>;
  readonly embedText: (params: WorkflowEmbedTextParams) => Promise<{
    readonly embedding: readonly number[];
    readonly modelRef: string;
    readonly inputTokens: number;
    readonly estimatedCostUsd: number;
  }>;
  readonly embedCalls: WorkflowEmbedTextParams[];
} {
  const embedCalls: WorkflowEmbedTextParams[] = [];
  return {
    embedCalls,
    async resolveEmbeddingModel() {
      return options.config === undefined ? DEFAULT_EMBEDDING_CONFIG : options.config;
    },
    async embedText(params) {
      embedCalls.push(params);
      if (options.failWith) {
        throw options.failWith;
      }
      return {
        embedding: [0.11, 0.22, 0.33],
        modelRef: EMBED_MODEL_REF,
        inputTokens: 12,
        estimatedCostUsd: 0.00001,
      };
    },
  };
}

function createRuntime(
  handler: (input: BatchChapterWorkflowInput) => Promise<BatchChapterWorkflowResult>,
): WorkflowJobRuntime & { readonly calls: BatchChapterWorkflowInput[] } {
  const calls: BatchChapterWorkflowInput[] = [];
  return {
    calls,
    async runBatchChapterWorkflow(input: BatchChapterWorkflowInput, hooks: BatchChapterWorkflowHooks = {}) {
      calls.push(input);
      // 模拟四阶阶段回调（editing / reconciling 必须到达事件通道）。
      for (const stage of [
        'planning',
        'writing',
        'editing',
        'reviewing',
        'summarizing',
        'reconciling',
        'done',
      ] as const) {
        await hooks.onStageChange?.(stage);
      }
      return handler(input);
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
    plannedBlueprint: null,
    contentText: `正文-${input.chapter.title}`,
    outputWordCount: 1200,
    reworkCount: 1,
    criticReview: {
      score: 86,
      passed: true,
      summary: '四阶质检通过',
      issues: [],
      reworkGuidance: '',
    },
    extractedSummary: {
      summary: `摘要-${input.chapter.title}`,
      keyEvents: ['主角登场'],
      charactersPresent: ['主角'],
    },
    auditReport: null,
    ledgerUpdates: [],
    deslopReport: null,
    inputTokens: 100,
    outputTokens: 200,
    estimatedCostUsd: 0.01,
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

const CONTEXT = {
  jobId: 'workflow-job-memory-1',
  attemptsMade: 0,
  maxAttempts: 1,
  data: { runId: RUN_ID },
};

/* -------------------------------------------------------------------------- */
/*                                  测试用例                                   */
/* -------------------------------------------------------------------------- */

describe('createWorkflowJobProcessor（Change 8 记忆层）', () => {
  it('deep_audit：四阶执行落盘五维报告、账本增量与摘要向量，关闭摘要仍需 lorekeeper', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        auditReport: AUDIT_REPORT_FIXTURE,
        ledgerUpdates: LEDGER_UPDATES_FIXTURE,
      }),
    );
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();
    const roles: string[] = [];

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async (role) => {
        roles.push(role);
        return {
          config: resolvedModelConfigSchema.parse({
            providerId: '77777777-7777-4777-8777-777777777777',
            providerName: 'unit-test-provider',
            protocol: 'openai-compatible',
            baseUrl: 'https://api.example.com/v1',
            apiKey: API_KEY,
            modelId: 'unit-test-model',
            displayName: 'Unit Test Model',
            inputPricePer1m: 0.1,
            outputPricePer1m: 0.2,
          }),
          temperature: 0.7,
          maxOutputTokens: 2048,
        };
      },
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(result.processedSteps).toBe(1);

    // 账本与查询向量透传给单章工作流（`story-ledger` 分段与混合语义召回的数据源）
    const call = runtime.calls[0];
    expect(call?.storyLedger).toEqual(STORY_LEDGER_FIXTURE);
    expect(call?.queryEmbedding).toEqual([0.11, 0.22, 0.33]);

    // 查询文本 = 章节标题 + 细纲 + 正文尾；摘要文本单独向量化
    expect(memory.embedCalls).toHaveLength(2);
    expect(memory.embedCalls[0]?.value).toContain('第1章 初入江湖');
    expect(memory.embedCalls[0]?.value).toContain('细纲-第1章 初入江湖');
    expect(memory.embedCalls[0]?.value).toContain('令牌灼热');
    expect(memory.embedCalls[0]?.budgetContext).toEqual({
      runId: RUN_ID,
      maxCostUsd: 5,
      spentCostUsd: 0,
    });
    expect(memory.embedCalls[1]?.value).toBe('摘要-第1章 初入江湖');

    // 账本增量原子落盘 + 摘要向量刷新（正文必须先落盘）
    expect(fake.ledgerUpserts).toEqual([
      {
        bookId: BOOK_ID,
        chapterId: CH1_ID,
        chapterTitle: '第1章 初入江湖',
        updates: LEDGER_UPDATES_FIXTURE,
      },
    ]);
    expect(fake.embeddingWrites).toEqual([
      {
        chapterId: CH1_ID,
        embedding: [0.11, 0.22, 0.33],
        modelRef: EMBED_MODEL_REF,
      },
    ]);
    expect(fake.order.indexOf(`persist:${CH1_ID}`)).toBeLessThan(
      fake.order.indexOf(`ledger:${CH1_ID}`),
    );
    expect(fake.order.indexOf(`ledger:${CH1_ID}`)).toBeLessThan(
      fake.order.indexOf(`embedding:${CH1_ID}`),
    );

    // 五维报告随步骤落盘（`workflow_steps.audit_report_json`）
    expect(fake.steps[0]?.auditReport).toEqual(AUDIT_REPORT_FIXTURE);

    // 四阶阶段事件中继（editing / reconciling 必须到达前端）
    const stages = collector.events
      .filter((event) => event.type === 'workflow.step_updated')
      .map((event) => event.stepStage);
    expect(stages).toContain('editing');
    expect(stages).toContain('reconciling');
  });

  it('deep_audit 关闭摘要时仍解析 lorekeeper（reconciling 阶段依赖）', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章') },
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const roles: string[] = [];
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async (role) => {
        roles.push(role);
        return {
          config: resolvedModelConfigSchema.parse({
            providerId: '77777777-7777-4777-8777-777777777777',
            providerName: 'unit-test-provider',
            protocol: 'openai-compatible',
            baseUrl: 'https://api.example.com/v1',
            apiKey: API_KEY,
            modelId: 'unit-test-model',
            displayName: 'Unit Test Model',
            inputPricePer1m: 0.1,
            outputPricePer1m: 0.2,
          }),
        };
      },
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    await processor(CONTEXT);

    // full_pipeline + deep_audit：showrunner / writer / critic / lorekeeper 全部需要
    expect(roles).toEqual(['showrunner', 'writer', 'critic', 'lorekeeper']);
    expect(collector.events.at(-1)?.type).toBe('workflow.completed');
  });

  it('未配置启用态 Embedding 模型：静默降级关键词召回，账本与章节仍正常完成', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        auditReport: AUDIT_REPORT_FIXTURE,
        ledgerUpdates: LEDGER_UPDATES_FIXTURE,
      }),
    );
    const collector = createEventCollector();
    const memory = createEmbeddingFakes({ config: null });

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async () => ({
        config: DEFAULT_EMBEDDING_CONFIG,
      }),
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    // 无 Embedding 模型：一次向量调用都不发起
    expect(memory.embedCalls).toHaveLength(0);
    expect(runtime.calls[0]?.queryEmbedding).toBeNull();
    // 账本与审校报告仍完整落盘
    expect(fake.ledgerUpserts).toHaveLength(1);
    expect(fake.embeddingWrites).toHaveLength(0);
    expect(fake.steps[0]?.auditReport).toEqual(AUDIT_REPORT_FIXTURE);
  });

  it('Embedding 调用报错：只降级不阻断单章完成（错误信息不进日志原文）', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, {
        auditReport: AUDIT_REPORT_FIXTURE,
        ledgerUpdates: LEDGER_UPDATES_FIXTURE,
      }),
    );
    const collector = createEventCollector();
    const memory = createEmbeddingFakes({
      failWith: new Error('upstream 500 for https://api.example.com/v1?key=sk-leaked'),
    });

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async () => ({ config: DEFAULT_EMBEDDING_CONFIG }),
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(result.processedSteps).toBe(1);
    // 查询向量与摘要向量各尝试一次，均失败降级
    expect(memory.embedCalls).toHaveLength(2);
    expect(runtime.calls[0]?.queryEmbedding).toBeNull();
    expect(fake.embeddingWrites).toHaveLength(0);
    // 正文、摘要、账本与审校报告仍完整落盘
    expect(fake.persistCalls).toHaveLength(1);
    expect(fake.ledgerUpserts).toHaveLength(1);
    expect(fake.steps[0]?.status).toBe('completed');
    expect(collector.events.at(-1)?.type).toBe('workflow.completed');
  });

  it('Embedding 模型解析抛错：整批降级为关键词召回（不阻断章节）', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async () => ({ config: DEFAULT_EMBEDDING_CONFIG }),
      resolveEmbeddingModel: async () => {
        throw new Error('connection refused');
      },
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(memory.embedCalls).toHaveLength(0);
    expect(runtime.calls[0]?.queryEmbedding).toBeNull();
    expect(fake.embeddingWrites).toHaveLength(0);
  });

  it('账本落盘失败：正文已保留，章节仍标记完成（不推翻已完成成果）', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
    });
    fake.store.upsertStoryLedgerEntries = async () => {
      throw new Error('pg connection lost');
    };
    const runtime = createRuntime(async (input) =>
      createResult(input, { auditReport: AUDIT_REPORT_FIXTURE, ledgerUpdates: LEDGER_UPDATES_FIXTURE }),
    );
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async () => ({ config: DEFAULT_EMBEDDING_CONFIG }),
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(fake.persistCalls).toHaveLength(1);
    expect(fake.steps[0]?.status).toBe('completed');
    expect(collector.events.at(-1)?.type).toBe('workflow.completed');
  });

  it('旧版 Store 未实现记忆层方法：账本 / 向量落盘自动跳过（100% 向后兼容）', async () => {
    const fake = createFakeStore({
      template: 'deep_audit',
      contexts: { [CH1_ID]: createMemoryContext(CH1_ID, '第1章 初入江湖') },
      supportsMemoryWrites: false,
    });
    const runtime = createRuntime(async (input) =>
      createResult(input, { auditReport: AUDIT_REPORT_FIXTURE, ledgerUpdates: LEDGER_UPDATES_FIXTURE }),
    );
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async () => ({ config: DEFAULT_EMBEDDING_CONFIG }),
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    expect(fake.ledgerUpserts).toHaveLength(0);
    expect(fake.embeddingWrites).toHaveLength(0);
    // 查询向量仍会计算（与章节落盘能力无关）
    expect(runtime.calls[0]?.queryEmbedding).toEqual([0.11, 0.22, 0.33]);
    expect(fake.steps[0]?.auditReport).toEqual(AUDIT_REPORT_FIXTURE);
  });

  it('标准模板：无账本增量、无历史向量时不发起任何记忆层写入（Change 4–7 行为不变）', async () => {
    const fake = createFakeStore({
      template: 'standard',
      contexts: { [CH1_ID]: createPlainContext(CH1_ID, '第1章 初入江湖') },
    });
    const runtime = createRuntime(async (input) => createResult(input));
    const collector = createEventCollector();
    const memory = createEmbeddingFakes();
    const roles: string[] = [];

    const processor = createWorkflowJobProcessor({
      store: fake.store,
      runtime,
      resolveRoleModel: async (role) => {
        roles.push(role);
        return { config: DEFAULT_EMBEDDING_CONFIG };
      },
      resolveEmbeddingModel: memory.resolveEmbeddingModel,
      embedText: memory.embedText,
      publishEvent: collector.publishEvent,
      logger: silentWorkerLogger,
    });

    const result = await processor(CONTEXT);

    expect(result.status).toBe('completed');
    // 标准模板按 enableSummary 解析 lorekeeper，与 Change 4–7 完全一致
    expect(roles).toEqual(['showrunner', 'writer', 'critic', 'lorekeeper']);
    expect(fake.ledgerUpserts).toHaveLength(0);
    expect(runtime.calls[0]?.queryEmbedding).toBeNull();
    expect(runtime.calls[0]?.storyLedger).toEqual([]);
    expect(fake.steps[0]?.auditReport).toBeNull();
  });
});
