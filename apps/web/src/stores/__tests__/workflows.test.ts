import {
  WORKFLOW_TEMPLATE_DEFINITIONS,
  type ChapterBlueprint,
  type WorkflowAuditReport,
  type WorkflowDeslopReport,
  type WorkflowEvent,
  type WorkflowRunConfig,
  type WorkflowRunDetailDto,
  type WorkflowRunSummaryDto,
  type WorkflowStepDto,
  type WorkflowTemplateDefinitionDto,
} from '@fanxiaoshuo/shared';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/workflows', () => ({
  workflowsApi: {
    list: vi.fn(),
    createRun: vi.fn(),
    getRun: vi.fn(),
    pauseRun: vi.fn(),
    resumeRun: vi.fn(),
    cancelRun: vi.fn(),
    retryStep: vi.fn(),
    deleteRun: vi.fn(),
    listTemplates: vi.fn(),
    updateStepBlueprint: vi.fn(),
    approveRun: vi.fn(),
    eventsUrl: vi.fn(),
  },
}));

import { ApiClientError } from '@/api/errors';
import { workflowsApi } from '@/api/workflows';
import {
  WORKFLOW_FALLBACK_POLL_MS,
  WORKFLOW_REFRESH_DEBOUNCE_MS,
  parseWorkflowEventFrame,
  useWorkflowsStore,
} from '@/stores/workflows';

const RUN_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER_RUN_ID = 'aaaaaaaa-2222-4222-8222-222222222222';
const BOOK_ID = 'bbbbbbbb-1111-4111-8111-111111111111';
const CHAPTER_1 = 'cccccccc-1111-4111-8111-111111111111';
const CHAPTER_2 = 'cccccccc-2222-4222-8222-222222222222';
const STEP_1 = 'dddddddd-1111-4111-8111-111111111111';
const STEP_2 = 'dddddddd-2222-4222-8222-222222222222';
const NOW = '2024-05-01T10:00:00.000Z';
const LATER = '2024-05-01T10:05:00.000Z';

const CONFIG: WorkflowRunConfig = {
  enableCritic: true,
  minPassScore: 75,
  maxReworkRounds: 1,
  enableSummary: true,
  maxContextTokens: 64_000,
  instruction: '',
  template: 'standard',
  referenceBlueprintId: null,
  platformFlavor: null,
  enableDeslop: false,
  segmentCount: 3,
};

const BLUEPRINT: ChapterBlueprint = {
  chapterGoal: '夺回夜灯城的码头钥匙',
  sceneBeats: ['码头对峙', '暗巷追踪', '灯塔决断'],
  coreConflict: '守夜人的旧誓与家族血债',
  turningPoint: '老账房交出真正的钥匙拓片',
  foreshadowingHooks: ['锈蚀铜牌上的陌生徽记'],
  characterStates: ['沈砚：左臂受伤，仍在强撑'],
  endingHook: '灯塔熄灭前一瞬，海面浮起第二艘船',
};

const DESLOP_REPORT: WorkflowDeslopReport = {
  applied: true,
  beforeClicheCount: 6,
  afterClicheCount: 0,
  matchedCliches: ['不由得', '眼中闪过一丝'],
  scoreBefore: 64,
  scoreAfter: 100,
};

/** Change 8：`deep_audit` 五维审校报告（落盘 `workflow_steps.audit_report_json`）。 */
const AUDIT_REPORT: WorkflowAuditReport = {
  overallScore: 82,
  passed: true,
  dimensions: {
    consistency: 88,
    pacing: 79,
    characterVoice: 84,
    hookStrength: 90,
    proseQuality: 69,
  },
  summary: '设定一致，章尾钩子有力，文笔可再收紧。',
  issues: ['第 3 段叙述略拖沓'],
  ledgerUpdatesCount: 2,
};

function makeStep(overrides: Partial<WorkflowStepDto> = {}): WorkflowStepDto {
  return {
    id: STEP_1,
    runId: RUN_ID,
    chapterId: CHAPTER_1,
    stepIndex: 0,
    chapterTitleSnapshot: '第1章 夜行',
    status: 'pending',
    stage: 'idle',
    reworkCount: 0,
    criticScore: null,
    criticPassed: null,
    criticSummary: null,
    criticIssues: [],
    blueprint: null,
    deslopReport: null,
    auditReport: null,
    outputWordCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    backupRevisionId: null,
    errorCode: null,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<WorkflowRunSummaryDto> = {}): WorkflowRunSummaryDto {
  return {
    id: RUN_ID,
    bookId: BOOK_ID,
    bookTitle: '长夜灯河',
    mode: 'full_pipeline',
    status: 'queued',
    config: CONFIG,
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
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<WorkflowRunDetailDto> = {}): WorkflowRunDetailDto {
  return {
    ...makeSummary(),
    steps: [
      makeStep(),
      makeStep({
        id: STEP_2,
        chapterId: CHAPTER_2,
        stepIndex: 1,
        chapterTitleSnapshot: '第2章 灯下',
      }),
    ],
    ...overrides,
  };
}

function makeEvent(overrides: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    type: 'workflow.step_updated',
    runId: RUN_ID,
    bookId: BOOK_ID,
    status: 'running',
    timestamp: LATER,
    totalSteps: 2,
    completedSteps: 0,
    failedSteps: 0,
    spentCostUsd: 0,
    maxCostUsd: 5,
    pauseReason: null,
    stepId: null,
    chapterId: null,
    stepIndex: null,
    stepStatus: null,
    stepStage: null,
    criticScore: null,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

/** 最小 EventSource 替身：手动派发 `open` / `error` / 自定义事件帧。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
  }

  close(): void {
    this.closed = true;
  }

  emitOpen(): void {
    this.onopen?.(new Event('open'));
  }

  emitError(): void {
    this.onerror?.(new Event('error'));
  }

  emit(type: string, data?: string): void {
    const event = { data } as MessageEvent<string>;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event as unknown as Event);
    }
  }
}

const listMock = vi.mocked(workflowsApi.list);
const createRunMock = vi.mocked(workflowsApi.createRun);
const getRunMock = vi.mocked(workflowsApi.getRun);
const pauseMock = vi.mocked(workflowsApi.pauseRun);
const resumeMock = vi.mocked(workflowsApi.resumeRun);
const cancelMock = vi.mocked(workflowsApi.cancelRun);
const retryMock = vi.mocked(workflowsApi.retryStep);
const deleteMock = vi.mocked(workflowsApi.deleteRun);
const listTemplatesMock = vi.mocked(workflowsApi.listTemplates);
const updateStepBlueprintMock = vi.mocked(workflowsApi.updateStepBlueprint);
const approveMock = vi.mocked(workflowsApi.approveRun);
const eventsUrlMock = vi.mocked(workflowsApi.eventsUrl);

let store: ReturnType<typeof useWorkflowsStore>;

beforeEach(() => {
  setActivePinia(createPinia());
  store = useWorkflowsStore();
  eventsUrlMock.mockReturnValue('/api/v1/workflows/events');
  FakeEventSource.instances = [];
});

afterEach(() => {
  store.disconnectEvents();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('useWorkflowsStore · 批次列表与创建', () => {
  it('加载批次列表并记录分页与筛选参数', async () => {
    listMock.mockResolvedValue({
      items: [makeSummary()],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    await store.loadRuns();

    expect(listMock).toHaveBeenCalledWith({
      bookId: undefined,
      status: undefined,
      template: undefined,
      page: 1,
      pageSize: 20,
    });
    expect(store.runs).toHaveLength(1);
    expect(store.total).toBe(1);
    expect(store.listLoading).toBe(false);
    expect(store.listError).toBeNull();
  });

  it('列表加载失败时收敛错误文案', async () => {
    listMock.mockRejectedValue(
      new ApiClientError('后端未启动', { code: 'NETWORK_ERROR', status: 0 }),
    );

    await expect(store.loadRuns()).rejects.toThrow('后端未启动');

    expect(store.listError).toBe('后端未启动');
    expect(store.listLoading).toBe(false);
    expect(store.runs).toHaveLength(0);
  });

  it('创建批次后自动选中并把摘要插入列表头部', async () => {
    createRunMock.mockResolvedValue(makeDetail());

    const created = await store.createRun({
      bookId: BOOK_ID,
      mode: 'full_pipeline',
      chapterIds: [CHAPTER_1, CHAPTER_2],
      maxCostUsd: 5,
    });

    expect(createRunMock).toHaveBeenCalledTimes(1);
    expect(created.id).toBe(RUN_ID);
    expect(store.selectedRunId).toBe(RUN_ID);
    expect(store.selectedRun?.id).toBe(RUN_ID);
    expect(store.selectedRun?.steps).toHaveLength(2);
    expect(store.runs[0]?.id).toBe(RUN_ID);
    expect(store.runs[0]).not.toHaveProperty('steps');
    expect(store.total).toBe(1);
    expect(store.creating).toBe(false);
    expect(store.createError).toBeNull();
    expect(store.createErrorCode).toBeNull();
  });

  it('创建失败时保留角色未绑定错误码以便引导去模型配置', async () => {
    createRunMock.mockRejectedValue(
      new ApiClientError('审稿角色尚未绑定模型', { code: 'AGENT_ROLE_UNBOUND', status: 409 }),
    );

    await expect(
      store.createRun({ bookId: BOOK_ID, mode: 'full_pipeline', chapterIds: [CHAPTER_1] }),
    ).rejects.toThrow('审稿角色尚未绑定模型');

    expect(store.createError).toBe('审稿角色尚未绑定模型');
    expect(store.createErrorCode).toBe('AGENT_ROLE_UNBOUND');
    expect(store.creating).toBe(false);
    expect(store.runs).toHaveLength(0);
    expect(store.selectedRunId).toBeNull();
  });
});

describe('useWorkflowsStore · 生命周期控制', () => {
  function seedSelection(): void {
    store.runs = [makeSummary({ status: 'running' })];
    store.total = 1;
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });
  }

  it('暂停批次后同步详情与列表摘要', async () => {
    seedSelection();
    pauseMock.mockResolvedValue(makeDetail({ status: 'paused', pauseReason: 'USER_PAUSED' }));

    await store.pauseRun(RUN_ID);

    expect(pauseMock).toHaveBeenCalledWith(RUN_ID);
    expect(store.selectedRun?.status).toBe('paused');
    expect(store.selectedRun?.pauseReason).toBe('USER_PAUSED');
    expect(store.runs[0]?.status).toBe('paused');
    expect(store.mutating).toBe(false);
  });

  it('上调预算后续跑并记录新的预算上限', async () => {
    seedSelection();
    store.selectedRun = makeDetail({
      status: 'paused',
      pauseReason: 'BUDGET_EXCEEDED',
      maxCostUsd: 0.5,
      spentCostUsd: 0.5,
      completedSteps: 1,
    });
    resumeMock.mockResolvedValue(
      makeDetail({ status: 'running', maxCostUsd: 12, spentCostUsd: 0.5, completedSteps: 1 }),
    );

    await store.resumeRun(RUN_ID, { maxCostUsd: 12 });

    expect(resumeMock).toHaveBeenCalledWith(RUN_ID, { maxCostUsd: 12 });
    expect(store.selectedRun?.status).toBe('running');
    expect(store.selectedRun?.maxCostUsd).toBe(12);
    expect(store.selectedRun?.pauseReason).toBeNull();
    expect(store.runs[0]?.maxCostUsd).toBe(12);
  });

  it('取消批次后收敛为 cancelled', async () => {
    seedSelection();
    cancelMock.mockResolvedValue(
      makeDetail({ status: 'cancelled', finishedAt: LATER, completedSteps: 1 }),
    );

    await store.cancelRun(RUN_ID);

    expect(store.selectedRun?.status).toBe('cancelled');
    expect(store.selectedRun?.finishedAt).toBe(LATER);
    expect(store.runs[0]?.status).toBe('cancelled');
  });

  it('重试单个失败步骤并把该步重置为 pending', async () => {
    seedSelection();
    store.selectedRun = makeDetail({
      status: 'failed',
      steps: [makeStep({ status: 'failed', errorCode: 'UPSTREAM_ERROR' }), makeStep({ id: STEP_2 })],
    });
    retryMock.mockResolvedValue(
      makeDetail({
        status: 'queued',
        steps: [makeStep({ status: 'pending' }), makeStep({ id: STEP_2 })],
      }),
    );

    await store.retryStep(RUN_ID, STEP_1);

    expect(retryMock).toHaveBeenCalledWith(RUN_ID, STEP_1);
    expect(store.retryingStepId).toBeNull();
    expect(store.selectedRun?.steps[0]?.status).toBe('pending');
    expect(store.selectedRun?.status).toBe('queued');
  });

  it('删除终态批次后清空选中并维护总数', async () => {
    seedSelection();
    store.selectedRun = makeDetail({ status: 'completed', finishedAt: LATER });
    deleteMock.mockResolvedValue(undefined);

    await store.deleteRun(RUN_ID);

    expect(deleteMock).toHaveBeenCalledWith(RUN_ID);
    expect(store.runs).toHaveLength(0);
    expect(store.total).toBe(0);
    expect(store.selectedRunId).toBeNull();
    expect(store.selectedRun).toBeNull();
    expect(store.mutating).toBe(false);
  });
});

describe('useWorkflowsStore · 实时事件合并', () => {
  it('workflow-event 精准更新步骤阶段、审稿分与批次进度', () => {
    store.runs = [makeSummary({ status: 'running' })];
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });

    store.applyWorkflowEvent(
      makeEvent({
        stepId: STEP_1,
        chapterId: CHAPTER_1,
        stepIndex: 0,
        stepStatus: 'completed',
        stepStage: 'reviewing',
        criticScore: 88,
        status: 'running',
        completedSteps: 1,
        spentCostUsd: 0.23,
        totalSteps: 2,
      }),
    );

    const step = store.selectedRun?.steps[0];
    expect(step?.status).toBe('completed');
    expect(step?.stage).toBe('reviewing');
    expect(step?.criticScore).toBe(88);
    expect(step?.criticPassed).toBe(true);
    expect(step?.finishedAt).toBe(LATER);
    expect(store.selectedRun?.completedSteps).toBe(1);
    expect(store.selectedRun?.spentCostUsd).toBeCloseTo(0.23);
    expect(store.runs[0]?.completedSteps).toBe(1);
    expect(store.runs[0]?.spentCostUsd).toBeCloseTo(0.23);
    // 步骤级事件不得污染批次级错误字段
    expect(store.runs[0]?.errorCode).toBeNull();
  });

  it('步骤级事件只在选中批次上合并，且忽略未选中批次的详情', () => {
    store.runs = [makeSummary({ status: 'running' })];
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });

    store.applyWorkflowEvent(
      makeEvent({
        runId: OTHER_RUN_ID,
        stepId: STEP_1,
        stepStatus: 'failed',
        stepStage: 'writing',
        errorCode: 'UPSTREAM_TIMEOUT',
      }),
    );

    expect(store.selectedRun?.steps[0]?.status).toBe('pending');
    expect(store.selectedRun?.errorCode).toBeNull();
  });

  it('预算熔断暂停事件收敛 pauseReason 并在防抖后补全详情', async () => {
    vi.useFakeTimers();
    store.runs = [makeSummary({ status: 'running' })];
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });
    getRunMock.mockResolvedValue(
      makeDetail({
        status: 'paused',
        pauseReason: 'BUDGET_EXCEEDED',
        maxCostUsd: 0.2,
        spentCostUsd: 0.2,
        completedSteps: 1,
      }),
    );
    listMock.mockResolvedValue({
      items: [makeSummary({ status: 'paused', pauseReason: 'BUDGET_EXCEEDED' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    store.applyWorkflowEvent(
      makeEvent({
        type: 'workflow.paused',
        status: 'paused',
        pauseReason: 'BUDGET_EXCEEDED',
        completedSteps: 1,
        spentCostUsd: 0.2,
        maxCostUsd: 0.2,
      }),
    );

    expect(store.selectedRun?.status).toBe('paused');
    expect(store.selectedRun?.pauseReason).toBe('BUDGET_EXCEEDED');
    expect(store.selectedRun?.spentCostUsd).toBeCloseTo(0.2);
    expect(store.runs[0]?.pauseReason).toBe('BUDGET_EXCEEDED');
    expect(getRunMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_DEBOUNCE_MS + 20);

    expect(getRunMock).toHaveBeenCalledWith(RUN_ID);
    expect(listMock).toHaveBeenCalled();
    expect(store.selectedRun?.steps).toHaveLength(2);
  });

  it('截获非法 SSE 载荷并丢弃', () => {
    const valid = new Event('workflow-event');
    Object.defineProperty(valid, 'data', { value: JSON.stringify(makeEvent()) });
    expect(parseWorkflowEventFrame(valid)?.runId).toBe(RUN_ID);

    const broken = new Event('workflow-event');
    Object.defineProperty(broken, 'data', { value: '{not-json' });
    expect(parseWorkflowEventFrame(broken)).toBeNull();

    const schemaMismatch = new Event('workflow-event');
    Object.defineProperty(schemaMismatch, 'data', { value: JSON.stringify({ type: 'nope' }) });
    expect(parseWorkflowEventFrame(schemaMismatch)).toBeNull();
  });
});

describe('useWorkflowsStore · SSE 订阅与轮询兜底', () => {
  it('连接事件流并应用 workflow-event 帧', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    store.runs = [makeSummary({ status: 'running' })];
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });

    store.connectEvents();

    expect(store.sseStatus).toBe('connecting');
    const source = FakeEventSource.instances.at(-1);
    expect(source?.url).toBe('/api/v1/workflows/events');

    source?.emitOpen();
    expect(store.sseStatus).toBe('connected');

    source?.emit('ready');
    source?.emit(
      'workflow-event',
      JSON.stringify(
        makeEvent({
          stepId: STEP_2,
          chapterId: CHAPTER_2,
          stepIndex: 1,
          stepStatus: 'running',
          stepStage: 'writing',
        }),
      ),
    );

    expect(store.selectedRun?.steps[1]?.stage).toBe('writing');

    // 非法帧不得破坏本地状态
    source?.emit('workflow-event', 'bad-json');
    source?.emit('workflow-event', JSON.stringify({ type: 'nope' }));
    expect(store.selectedRun?.steps[1]?.stage).toBe('writing');

    store.disconnectEvents();
    expect(source?.closed).toBe(true);
    expect(store.sseStatus).toBe('disconnected');
  });

  it('SSE 降级时对活跃批次启用低频轮询并在离开时彻底清理', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    listMock.mockResolvedValue({
      items: [makeSummary({ status: 'running' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    getRunMock.mockResolvedValue(makeDetail({ status: 'running' }));

    await store.loadRuns();
    store.connectEvents();

    const source = FakeEventSource.instances.at(-1);
    source?.emitError();
    expect(store.sseStatus).toBe('error');

    listMock.mockClear();
    await vi.advanceTimersByTimeAsync(WORKFLOW_FALLBACK_POLL_MS + 20);
    expect(listMock).toHaveBeenCalledTimes(1);

    store.disconnectEvents();
    expect(store.sseStatus).toBe('disconnected');

    listMock.mockClear();
    await vi.advanceTimersByTimeAsync(WORKFLOW_FALLBACK_POLL_MS * 2);
    expect(listMock).not.toHaveBeenCalled();
  });

  it('环境不支持 EventSource 时直接降级为轮询', () => {
    vi.stubGlobal('EventSource', undefined);
    store.runs = [makeSummary({ status: 'running' })];
    store.connectEvents();

    expect(store.sseStatus).toBe('error');
    store.disconnectEvents();
  });
});

describe('useWorkflowsStore · 模板目录与筛选', () => {
  it('默认以共享模板定义兜底，loadTemplates 可刷新为服务端口径', async () => {
    expect(store.templates).toHaveLength(WORKFLOW_TEMPLATE_DEFINITIONS.length);
    expect(store.templates.map((item) => item.id)).toEqual([
      'standard',
      'deconstruct_imitate',
      'blueprint_hitl',
      'viral_deslop',
      'deep_audit',
    ]);
    expect(store.templateById('deep_audit')?.name).toBe('深度四阶质检流');

    const remote: WorkflowTemplateDefinitionDto[] = WORKFLOW_TEMPLATE_DEFINITIONS.map((item) =>
      item.id === 'viral_deslop' ? { ...item, tagline: '服务端最新卖点' } : { ...item },
    );
    listTemplatesMock.mockResolvedValue({ templates: remote });

    await store.loadTemplates();

    expect(listTemplatesMock).toHaveBeenCalledTimes(1);
    expect(store.templateById('viral_deslop')?.tagline).toBe('服务端最新卖点');
    expect(store.templateById('blueprint_hitl')?.supportsApprovalGate).toBe(true);
  });

  it('模板目录拉取失败时静默回退到共享定义', async () => {
    listTemplatesMock.mockRejectedValue(
      new ApiClientError('后端未启动', { code: 'NETWORK_ERROR', status: 0 }),
    );

    await store.loadTemplates();

    expect(store.templates).toHaveLength(WORKFLOW_TEMPLATE_DEFINITIONS.length);
    expect(store.listError).toBeNull();
  });

  it('模板筛选写入查询串并重置到第一页', async () => {
    store.page = 3;
    listMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });

    store.setTemplateFilter('blueprint_hitl');
    await store.loadRuns();

    expect(store.templateFilter).toBe('blueprint_hitl');
    expect(listMock).toHaveBeenCalledWith({
      bookId: undefined,
      status: undefined,
      template: 'blueprint_hitl',
      page: 1,
      pageSize: 20,
    });

    store.setTemplateFilter(null);
    expect(store.templateFilter).toBeNull();
  });
});

describe('useWorkflowsStore · 蓝图人审协同流', () => {
  it('workflow.awaiting_approval 事件收敛批次状态并防抖补拉蓝图详情', async () => {
    vi.useFakeTimers();
    store.runs = [makeSummary({ status: 'running', template: 'blueprint_hitl' })];
    store.total = 1;
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running', template: 'blueprint_hitl' });
    getRunMock.mockResolvedValue(
      makeDetail({
        status: 'awaiting_approval',
        template: 'blueprint_hitl',
        steps: [
          makeStep({ status: 'pending', stage: 'blueprint_ready', blueprint: BLUEPRINT }),
          makeStep({
            id: STEP_2,
            chapterId: CHAPTER_2,
            stepIndex: 1,
            chapterTitleSnapshot: '第2章 灯下',
            status: 'pending',
            stage: 'blueprint_ready',
            blueprint: BLUEPRINT,
          }),
        ],
      }),
    );
    listMock.mockResolvedValue({
      items: [makeSummary({ status: 'awaiting_approval', template: 'blueprint_hitl' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    store.applyWorkflowEvent(
      makeEvent({ type: 'workflow.awaiting_approval', status: 'awaiting_approval' }),
    );

    expect(store.selectedRun?.status).toBe('awaiting_approval');
    expect(store.runs[0]?.status).toBe('awaiting_approval');
    expect(getRunMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_DEBOUNCE_MS + 20);

    expect(getRunMock).toHaveBeenCalledWith(RUN_ID);
    expect(store.selectedRun?.steps[0]?.blueprint?.turningPoint).toBe(
      '老账房交出真正的钥匙拓片',
    );
    expect(store.selectedRun?.steps[0]?.stage).toBe('blueprint_ready');
    // `awaiting_approval` 非终态：不写入结束时间
    expect(store.selectedRun?.finishedAt).toBeNull();
  });

  it('阶段事件 segmenting / refining / deslopping / editing / reconciling 直接合并而不触发补拉', () => {
    store.runs = [makeSummary({ status: 'running' })];
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'running' });

    for (const stage of [
      'segmenting',
      'refining',
      'deslopping',
      'editing',
      'reconciling',
    ] as const) {
      store.applyWorkflowEvent(
        makeEvent({
          stepId: STEP_1,
          chapterId: CHAPTER_1,
          stepIndex: 0,
          stepStatus: 'running',
          stepStage: stage,
        }),
      );
      expect(store.selectedRun?.steps[0]?.stage).toBe(stage);
    }

    expect(getRunMock).not.toHaveBeenCalled();
  });

  it('在线保存章节蓝图后原地更新选中批次的对应步骤', async () => {
    store.runs = [makeSummary({ status: 'awaiting_approval', template: 'blueprint_hitl' })];
    store.total = 1;
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'awaiting_approval' });
    const updated = makeStep({
      status: 'pending',
      stage: 'blueprint_ready',
      blueprint: BLUEPRINT,
    });
    updateStepBlueprintMock.mockResolvedValue(updated);

    const saved = await store.updateStepBlueprint(RUN_ID, STEP_1, BLUEPRINT);

    expect(updateStepBlueprintMock).toHaveBeenCalledWith(RUN_ID, STEP_1, { blueprint: BLUEPRINT });
    expect(saved.blueprint?.chapterGoal).toBe(BLUEPRINT.chapterGoal);
    expect(store.selectedRun?.steps[0]?.blueprint?.sceneBeats).toHaveLength(3);
    expect(store.selectedRun?.steps[1]?.blueprint).toBeNull();
    expect(store.savingBlueprintStepId).toBeNull();
    // 详情已原地更新，不需要整批重拉
    expect(getRunMock).not.toHaveBeenCalled();
  });

  it('保存蓝图失败时收敛 loading 并向调用方抛出错误', async () => {
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'awaiting_approval' });
    updateStepBlueprintMock.mockRejectedValue(
      new ApiClientError('当前状态不允许修改蓝图', {
        code: 'WORKFLOW_INVALID_STATE',
        status: 409,
      }),
    );

    await expect(store.updateStepBlueprint(RUN_ID, STEP_1, BLUEPRINT)).rejects.toThrow(
      '当前状态不允许修改蓝图',
    );

    expect(store.savingBlueprintStepId).toBeNull();
    expect(store.selectedRun?.steps[0]?.blueprint).toBeNull();
  });

  it('批准放行后同步批次状态、蓝图批准标记与列表摘要', async () => {
    store.runs = [makeSummary({ status: 'awaiting_approval', template: 'blueprint_hitl' })];
    store.total = 1;
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'awaiting_approval', template: 'blueprint_hitl' });
    approveMock.mockResolvedValue(
      makeDetail({
        status: 'queued',
        template: 'blueprint_hitl',
        blueprintApproved: true,
        approvedAt: LATER,
        maxCostUsd: 9,
        steps: [
          makeStep({ status: 'pending', stage: 'idle', blueprint: BLUEPRINT }),
          makeStep({ id: STEP_2, chapterId: CHAPTER_2, stepIndex: 1 }),
        ],
      }),
    );

    await store.approveRun(RUN_ID, 9);

    expect(approveMock).toHaveBeenCalledWith(RUN_ID, { maxCostUsd: 9 });
    expect(store.approving).toBe(false);
    expect(store.selectedRun?.status).toBe('queued');
    expect(store.selectedRun?.blueprintApproved).toBe(true);
    expect(store.selectedRun?.approvedAt).toBe(LATER);
    expect(store.selectedRun?.maxCostUsd).toBe(9);
    expect(store.selectedRun?.steps[0]?.blueprint?.endingHook).toBe(BLUEPRINT.endingHook);
    expect(store.runs[0]?.status).toBe('queued');
    expect(store.runs[0]?.blueprintApproved).toBe(true);
    expect(store.runs[0]).not.toHaveProperty('steps');
  });

  it('未传预算时以空负载批准放行', async () => {
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({ status: 'awaiting_approval', template: 'blueprint_hitl' });
    approveMock.mockResolvedValue(
      makeDetail({ status: 'queued', template: 'blueprint_hitl', blueprintApproved: true }),
    );

    await store.approveRun(RUN_ID);

    expect(approveMock).toHaveBeenCalledWith(RUN_ID, {});
    expect(store.selectedRun?.status).toBe('queued');
  });

  it('去 AI 味报告随详情下发后可被直接读取', () => {
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({
      status: 'completed',
      template: 'viral_deslop',
      steps: [
        makeStep({
          status: 'completed',
          stage: 'done',
          criticScore: 88,
          deslopReport: DESLOP_REPORT,
        }),
      ],
    });

    const report = store.selectedRun?.steps[0]?.deslopReport;
    expect(report?.applied).toBe(true);
    expect(report?.beforeClicheCount).toBe(6);
    expect(report?.afterClicheCount).toBe(0);
    expect(report?.scoreAfter).toBe(100);
  });

  it('deep_audit 五维报告随详情下发后可被直接读取', () => {
    store.selectedRunId = RUN_ID;
    store.selectedRun = makeDetail({
      status: 'completed',
      template: 'deep_audit',
      steps: [
        makeStep({
          status: 'completed',
          stage: 'reconciling',
          criticScore: 82,
          auditReport: AUDIT_REPORT,
        }),
      ],
    });

    const report = store.selectedRun?.steps[0]?.auditReport;
    expect(report?.overallScore).toBe(82);
    expect(report?.passed).toBe(true);
    expect(report?.dimensions.consistency).toBe(88);
    expect(report?.dimensions.proseQuality).toBe(69);
    expect(report?.ledgerUpdatesCount).toBe(2);
    expect(store.selectedRun?.steps[0]?.stage).toBe('reconciling');
  });
});
