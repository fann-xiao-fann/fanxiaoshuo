import { describe, expect, it } from 'vitest';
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
  WORKFLOW_EVENT_TYPES,
  WORKFLOW_MODES,
  WORKFLOW_MODE_LABELS,
  WORKFLOW_PAUSE_REASONS,
  WORKFLOW_PAUSE_REASON_LABELS,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STATUS_LABELS,
  WORKFLOW_SSE_EVENT_NAMES,
  WORKFLOW_STATUS_TO_EVENT_TYPE,
  WORKFLOW_STEP_STAGES,
  WORKFLOW_STEP_STATUSES,
  WORKFLOW_STEP_STATUS_LABELS,
  WORKFLOW_STEP_STAGE_LABELS,
  WORKFLOW_TEMPLATES,
  WORKFLOW_TEMPLATE_DEFINITIONS,
  WORKFLOW_TEMPLATE_LABELS,
  WORKFLOW_TERMINAL_STATUSES,
  getWorkflowTemplateDefinition,
  isWorkflowTerminalStatus,
  workflowEventTypeSchema,
  workflowModeSchema,
  workflowPauseReasonSchema,
  workflowRunStatusSchema,
  workflowStepStageSchema,
  workflowStepStatusSchema,
  workflowTemplateSchema,
} from '../constants/workflows.js';
import {
  approveWorkflowRunSchema,
  autoCreateChaptersConfigSchema,
  chapterBlueprintSchema,
  createWorkflowRunSchema,
  resumeWorkflowRunSchema,
  updateWorkflowStepBlueprintSchema,
  WORKFLOW_AUDIT_DIMENSION_LABELS,
  workflowAuditDimensionsSchema,
  workflowAuditReportSchema,
  workflowDeslopReportSchema,
  workflowEventSchema,
  workflowJobPayloadSchema,
  workflowRunConfigSchema,
  workflowRunDetailDtoSchema,
  workflowRunListQuerySchema,
  workflowRunListResponseSchema,
  workflowRunSummaryDtoSchema,
  workflowStepDtoSchema,
  workflowTemplateDefinitionSchema,
  workflowTemplatesResponseSchema,
} from '../schemas/workflow.js';

const TS = '2025-06-07T08:09:10.000Z';
const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const STEP_ID = '33333333-3333-4333-8333-333333333333';
const CHAPTER_ID = '44444444-4444-4444-8444-444444444444';
const CHAPTER_ID_2 = '55555555-5555-4555-8555-555555555555';
const VOLUME_ID = '66666666-6666-4666-8666-666666666666';

const stepFixture = {
  id: STEP_ID,
  runId: RUN_ID,
  chapterId: CHAPTER_ID,
  stepIndex: 0,
  chapterTitleSnapshot: '第1章 初入宗门',
  status: 'completed',
  stage: 'done',
  reworkCount: 1,
  criticScore: 82,
  criticPassed: true,
  criticSummary: '节奏稳健，人物口吻统一',
  criticIssues: ['章末钩子略弱'],
  outputWordCount: 3120,
  inputTokens: 4200,
  outputTokens: 3800,
  estimatedCostUsd: 0.0123,
  backupRevisionId: null,
  errorCode: null,
  errorMessage: null,
  startedAt: TS,
  finishedAt: TS,
  createdAt: TS,
  updatedAt: TS,
};

const summaryFixture = {
  id: RUN_ID,
  bookId: BOOK_ID,
  bookTitle: '凡人问道录',
  mode: 'full_pipeline',
  status: 'running',
  config: {},
  totalSteps: 3,
  completedSteps: 1,
  failedSteps: 0,
  maxCostUsd: 5,
  spentCostUsd: 0.0123,
  totalInputTokens: 4200,
  totalOutputTokens: 3800,
  pauseRequested: false,
  cancelRequested: false,
  pauseReason: null,
  errorCode: null,
  errorMessage: null,
  startedAt: TS,
  finishedAt: null,
  createdAt: TS,
  updatedAt: TS,
};

describe('Change 4 批量流水线领域常量', () => {
  it('运行模式共 3 种且中文展示名完整', () => {
    expect(WORKFLOW_MODES).toEqual(['outline_only', 'write_chapters', 'full_pipeline']);
    expect(Object.keys(WORKFLOW_MODE_LABELS)).toHaveLength(WORKFLOW_MODES.length);
    expect(WORKFLOW_MODE_LABELS.outline_only).toBe('仅拆细纲');
    expect(WORKFLOW_MODE_LABELS.write_chapters).toBe('批量成文');
    expect(WORKFLOW_MODE_LABELS.full_pipeline).toBe('全链路生产');

    for (const mode of WORKFLOW_MODES) {
      expect(workflowModeSchema.safeParse(mode).success).toBe(true);
    }
    expect(workflowModeSchema.safeParse('rewrite_all').success).toBe(false);
  });

  it('运行状态共 7 种且中文展示名完整', () => {
    expect(WORKFLOW_RUN_STATUSES).toEqual([
      'queued',
      'running',
      'paused',
      'awaiting_approval',
      'completed',
      'failed',
      'cancelled',
    ]);
    expect(Object.keys(WORKFLOW_RUN_STATUS_LABELS)).toHaveLength(WORKFLOW_RUN_STATUSES.length);
    expect(WORKFLOW_RUN_STATUS_LABELS.queued).toBe('排队中');
    expect(WORKFLOW_RUN_STATUS_LABELS.running).toBe('运行中');
    expect(WORKFLOW_RUN_STATUS_LABELS.paused).toBe('已暂停');
    expect(WORKFLOW_RUN_STATUS_LABELS.awaiting_approval).toBe('待人工审核蓝图');
    expect(WORKFLOW_RUN_STATUS_LABELS.completed).toBe('已完成');
    expect(WORKFLOW_RUN_STATUS_LABELS.failed).toBe('已失败');
    expect(WORKFLOW_RUN_STATUS_LABELS.cancelled).toBe('已取消');

    for (const status of WORKFLOW_RUN_STATUSES) {
      expect(workflowRunStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(workflowRunStatusSchema.safeParse('waiting').success).toBe(false);
  });

  it('终态判定仅覆盖 completed / failed / cancelled', () => {
    expect(WORKFLOW_TERMINAL_STATUSES).toEqual(['completed', 'failed', 'cancelled']);
    expect(WORKFLOW_RUN_STATUSES.filter((status) => isWorkflowTerminalStatus(status))).toEqual([
      'completed',
      'failed',
      'cancelled',
    ]);
    expect(isWorkflowTerminalStatus('queued')).toBe(false);
    expect(isWorkflowTerminalStatus('running')).toBe(false);
    expect(isWorkflowTerminalStatus('paused')).toBe(false);
    // `awaiting_approval` 是可被批准的活跃门禁态，绝不能当成终态
    expect(isWorkflowTerminalStatus('awaiting_approval')).toBe(false);
  });

  it('步骤状态共 5 种且中文展示名完整', () => {
    expect(WORKFLOW_STEP_STATUSES).toEqual([
      'pending',
      'running',
      'completed',
      'failed',
      'skipped',
    ]);
    expect(Object.keys(WORKFLOW_STEP_STATUS_LABELS)).toHaveLength(WORKFLOW_STEP_STATUSES.length);
    expect(WORKFLOW_STEP_STATUS_LABELS.pending).toBe('待执行');
    expect(WORKFLOW_STEP_STATUS_LABELS.running).toBe('执行中');
    expect(WORKFLOW_STEP_STATUS_LABELS.completed).toBe('已完成');
    expect(WORKFLOW_STEP_STATUS_LABELS.failed).toBe('失败');
    expect(WORKFLOW_STEP_STATUS_LABELS.skipped).toBe('已跳过');

    for (const status of WORKFLOW_STEP_STATUSES) {
      expect(workflowStepStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(workflowStepStatusSchema.safeParse('reworking').success).toBe(false);
  });

  it('步骤阶段共 13 种且中文展示名完整', () => {
    expect(WORKFLOW_STEP_STAGES).toEqual([
      'idle',
      'planning',
      'blueprint_ready',
      'writing',
      'editing',
      'segmenting',
      'refining',
      'reviewing',
      'reworking',
      'deslopping',
      'summarizing',
      'reconciling',
      'done',
    ]);
    expect(Object.keys(WORKFLOW_STEP_STAGE_LABELS)).toHaveLength(WORKFLOW_STEP_STAGES.length);
    expect(WORKFLOW_STEP_STAGE_LABELS.planning).toBe('规划细纲');
    expect(WORKFLOW_STEP_STAGE_LABELS.blueprint_ready).toBe('蓝图待审核');
    expect(WORKFLOW_STEP_STAGE_LABELS.writing).toBe('撰写正文');
    expect(WORKFLOW_STEP_STAGE_LABELS.editing).toBe('编辑精修');
    expect(WORKFLOW_STEP_STAGE_LABELS.segmenting).toBe('分段成文');
    expect(WORKFLOW_STEP_STAGE_LABELS.refining).toBe('片段精修');
    expect(WORKFLOW_STEP_STAGE_LABELS.reviewing).toBe('审稿质检');
    expect(WORKFLOW_STEP_STAGE_LABELS.reworking).toBe('按意见返工');
    expect(WORKFLOW_STEP_STAGE_LABELS.deslopping).toBe('去 AI 味精修');
    expect(WORKFLOW_STEP_STAGE_LABELS.summarizing).toBe('提炼摘要');
    expect(WORKFLOW_STEP_STAGE_LABELS.reconciling).toBe('记忆校准');

    for (const stage of WORKFLOW_STEP_STAGES) {
      expect(workflowStepStageSchema.safeParse(stage).success).toBe(true);
    }
    expect(workflowStepStageSchema.safeParse('cancelled').success).toBe(false);
  });

  it('暂停原因共 2 种且中文展示名完整', () => {
    expect(WORKFLOW_PAUSE_REASONS).toEqual(['USER_PAUSED', 'BUDGET_EXCEEDED']);
    expect(Object.keys(WORKFLOW_PAUSE_REASON_LABELS)).toHaveLength(WORKFLOW_PAUSE_REASONS.length);
    expect(WORKFLOW_PAUSE_REASON_LABELS.USER_PAUSED).toBe('手动暂停');
    expect(WORKFLOW_PAUSE_REASON_LABELS.BUDGET_EXCEEDED).toBe('触及预算上限');

    for (const reason of WORKFLOW_PAUSE_REASONS) {
      expect(workflowPauseReasonSchema.safeParse(reason).success).toBe(true);
    }
    expect(workflowPauseReasonSchema.safeParse('USER_CANCELLED').success).toBe(false);
  });

  it('事件类型共 8 种且与批次状态映射自洽', () => {
    expect(WORKFLOW_EVENT_TYPES).toEqual([
      'workflow.queued',
      'workflow.running',
      'workflow.step_updated',
      'workflow.awaiting_approval',
      'workflow.paused',
      'workflow.completed',
      'workflow.failed',
      'workflow.cancelled',
    ]);

    for (const type of WORKFLOW_EVENT_TYPES) {
      expect(workflowEventTypeSchema.safeParse(type).success).toBe(true);
    }
    expect(workflowEventTypeSchema.safeParse('workflow.retried').success).toBe(false);

    // 每个批次状态都能映射到合法事件类型（步骤级事件不在映射内）
    for (const status of WORKFLOW_RUN_STATUSES) {
      const type = WORKFLOW_STATUS_TO_EVENT_TYPE[status];
      expect(WORKFLOW_EVENT_TYPES).toContain(type);
      expect(workflowEventTypeSchema.safeParse(type).success).toBe(true);
    }
    expect(WORKFLOW_STATUS_TO_EVENT_TYPE.awaiting_approval).toBe('workflow.awaiting_approval');
    expect(Object.values(WORKFLOW_STATUS_TO_EVENT_TYPE)).not.toContain('workflow.step_updated');
  });

  it('SSE 帧名与设计文档一致', () => {
    expect(WORKFLOW_SSE_EVENT_NAMES.ready).toBe('ready');
    expect(WORKFLOW_SSE_EVENT_NAMES.workflowEvent).toBe('workflow-event');
    expect(WORKFLOW_SSE_EVENT_NAMES.ping).toBe('ping');
  });

  it('预算 / 返工 / 章节数常量与设计文档一致', () => {
    expect(DEFAULT_WORKFLOW_MIN_PASS_SCORE).toBe(75);
    expect(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS).toBe(1);
    expect(MAX_WORKFLOW_REWORK_ROUNDS).toBe(3);
    expect(DEFAULT_WORKFLOW_MAX_COST_USD).toBe(5);
    expect(MIN_WORKFLOW_MAX_COST_USD).toBe(0.0001);
    expect(MAX_WORKFLOW_MAX_COST_USD).toBe(500);
    expect(MAX_WORKFLOW_CHAPTERS_PER_RUN).toBe(50);

    expect(DEFAULT_WORKFLOW_SEGMENT_COUNT).toBe(3);
    expect(MIN_WORKFLOW_SEGMENT_COUNT).toBe(2);
    expect(MAX_WORKFLOW_SEGMENT_COUNT).toBe(4);

    expect(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS).toBeLessThanOrEqual(MAX_WORKFLOW_REWORK_ROUNDS);
    expect(MIN_WORKFLOW_MAX_COST_USD).toBeLessThanOrEqual(DEFAULT_WORKFLOW_MAX_COST_USD);
    expect(DEFAULT_WORKFLOW_MAX_COST_USD).toBeLessThanOrEqual(MAX_WORKFLOW_MAX_COST_USD);
  });
});

describe('autoCreateChaptersConfigSchema', () => {
  it('默认不指定分卷且标题前缀为「第」', () => {
    const parsed = autoCreateChaptersConfigSchema.parse({ count: 3 });
    expect(parsed.volumeId).toBeNull();
    expect(parsed.titlePrefix).toBe('第');
    expect(parsed.count).toBe(3);
  });

  it('接受指定分卷并裁剪标题前缀空白', () => {
    const parsed = autoCreateChaptersConfigSchema.parse({
      volumeId: VOLUME_ID,
      count: 1,
      titlePrefix: '  卷一·第  ',
    });
    expect(parsed.volumeId).toBe(VOLUME_ID);
    expect(parsed.titlePrefix).toBe('卷一·第');
  });

  it('拒绝越界数量、超长前缀与未知字段', () => {
    expect(autoCreateChaptersConfigSchema.safeParse({ count: 0 }).success).toBe(false);
    expect(autoCreateChaptersConfigSchema.safeParse({ count: 1.5 }).success).toBe(false);
    expect(
      autoCreateChaptersConfigSchema.safeParse({ count: MAX_WORKFLOW_CHAPTERS_PER_RUN + 1 }).success,
    ).toBe(false);
    expect(
      autoCreateChaptersConfigSchema.safeParse({ count: MAX_WORKFLOW_CHAPTERS_PER_RUN }).success,
    ).toBe(true);
    expect(
      autoCreateChaptersConfigSchema.safeParse({ count: 1, titlePrefix: 'x'.repeat(61) }).success,
    ).toBe(false);
    expect(
      autoCreateChaptersConfigSchema.safeParse({ count: 1, volumeId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(autoCreateChaptersConfigSchema.safeParse({ count: 1, extra: true }).success).toBe(false);
  });
});

describe('workflowRunConfigSchema', () => {
  it('空对象即可得到完整默认配置', () => {
    const parsed = workflowRunConfigSchema.parse({});
    expect(parsed.enableCritic).toBe(true);
    expect(parsed.minPassScore).toBe(DEFAULT_WORKFLOW_MIN_PASS_SCORE);
    expect(parsed.maxReworkRounds).toBe(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS);
    expect(parsed.enableSummary).toBe(true);
    expect(parsed.targetWords).toBeUndefined();
    expect(parsed.maxContextTokens).toBe(DEFAULT_MAX_CONTEXT_TOKENS);
    expect(parsed.instruction).toBe('');
    // Change 7 新增字段全部带默认值，Change 4 既有调用零改动即可通过
    expect(parsed.template).toBe('standard');
    expect(parsed.referenceBlueprintId).toBeNull();
    expect(parsed.platformFlavor).toBeNull();
    expect(parsed.enableDeslop).toBe(false);
    expect(parsed.segmentCount).toBe(DEFAULT_WORKFLOW_SEGMENT_COUNT);
  });

  it('接受自定义配置并裁剪指令空白', () => {
    const parsed = workflowRunConfigSchema.parse({
      enableCritic: false,
      minPassScore: 60,
      maxReworkRounds: MAX_WORKFLOW_REWORK_ROUNDS,
      enableSummary: false,
      targetWords: 3500,
      maxContextTokens: MIN_MAX_CONTEXT_TOKENS,
      instruction: '  保持冷峻克制的中文网文语感  ',
    });
    expect(parsed.enableCritic).toBe(false);
    expect(parsed.enableSummary).toBe(false);
    expect(parsed.maxReworkRounds).toBe(MAX_WORKFLOW_REWORK_ROUNDS);
    expect(parsed.targetWords).toBe(3500);
    expect(parsed.maxContextTokens).toBe(MIN_MAX_CONTEXT_TOKENS);
    expect(parsed.instruction).toBe('保持冷峻克制的中文网文语感');
  });

  it('拒绝越界的审稿分与返工轮数', () => {
    expect(workflowRunConfigSchema.safeParse({ minPassScore: 0 }).success).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ minPassScore: 101 }).success).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ minPassScore: 100 }).success).toBe(true);
    expect(workflowRunConfigSchema.safeParse({ maxReworkRounds: -1 }).success).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ maxReworkRounds: MAX_WORKFLOW_REWORK_ROUNDS + 1 }).success,
    ).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ maxReworkRounds: 0 }).success).toBe(true);
  });

  it('拒绝越界的目标字数与上下文预算', () => {
    expect(workflowRunConfigSchema.safeParse({ targetWords: 99 }).success).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ targetWords: 100 }).success).toBe(true);
    expect(workflowRunConfigSchema.safeParse({ targetWords: 10_001 }).success).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ maxContextTokens: MIN_MAX_CONTEXT_TOKENS - 1 }).success,
    ).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ maxContextTokens: MAX_MAX_CONTEXT_TOKENS + 1 }).success,
    ).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ maxContextTokens: MAX_MAX_CONTEXT_TOKENS }).success,
    ).toBe(true);
    expect(
      workflowRunConfigSchema.safeParse({ instruction: 'x'.repeat(MAX_AI_INSTRUCTION_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it('拒绝未知字段（strictObject 防止契约漂移）', () => {
    expect(workflowRunConfigSchema.safeParse({ enableCritic: true, extra: 1 }).success).toBe(false);
  });

  it('接受 4 套模板专属配置', () => {
    const parsed = workflowRunConfigSchema.parse({
      template: 'deconstruct_imitate',
      referenceBlueprintId: CHAPTER_ID,
      platformFlavor: 'qidian',
      enableDeslop: true,
      segmentCount: MAX_WORKFLOW_SEGMENT_COUNT,
    });
    expect(parsed.template).toBe('deconstruct_imitate');
    expect(parsed.referenceBlueprintId).toBe(CHAPTER_ID);
    expect(parsed.platformFlavor).toBe('qidian');
    expect(parsed.enableDeslop).toBe(true);
    expect(parsed.segmentCount).toBe(MAX_WORKFLOW_SEGMENT_COUNT);
  });

  it('拒绝非法模板 / 平台风味 / 分段数与非法蓝图 ID', () => {
    expect(workflowRunConfigSchema.safeParse({ template: 'auto_flow' }).success).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ platformFlavor: 'tomato' }).success).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ segmentCount: MIN_WORKFLOW_SEGMENT_COUNT - 1 }).success,
    ).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ segmentCount: MAX_WORKFLOW_SEGMENT_COUNT + 1 }).success,
    ).toBe(false);
    expect(workflowRunConfigSchema.safeParse({ segmentCount: 2.5 }).success).toBe(false);
    expect(
      workflowRunConfigSchema.safeParse({ segmentCount: MIN_WORKFLOW_SEGMENT_COUNT }).success,
    ).toBe(true);
    expect(workflowRunConfigSchema.safeParse({ referenceBlueprintId: 'bp-1' }).success).toBe(false);
  });

  it('内联模板配置可随创建请求一并提交', () => {
    const parsed = createWorkflowRunSchema.parse({
      bookId: BOOK_ID,
      mode: 'full_pipeline',
      autoCreateChapters: { count: 2 },
      template: 'blueprint_hitl',
      enableDeslop: true,
      segmentCount: 4,
      platformFlavor: 'fanqie',
    });
    expect(parsed.template).toBe('blueprint_hitl');
    expect(parsed.enableDeslop).toBe(true);
    expect(parsed.segmentCount).toBe(4);
    expect(parsed.platformFlavor).toBe('fanqie');
  });
});

describe('createWorkflowRunSchema', () => {
  it('勾选已有章节时套用全部默认值', () => {
    const parsed = createWorkflowRunSchema.parse({
      bookId: BOOK_ID,
      mode: 'write_chapters',
      chapterIds: [CHAPTER_ID, CHAPTER_ID_2],
    });

    expect(parsed.bookId).toBe(BOOK_ID);
    expect(parsed.mode).toBe('write_chapters');
    expect(parsed.chapterIds).toEqual([CHAPTER_ID, CHAPTER_ID_2]);
    expect(parsed.autoCreateChapters).toBeUndefined();
    expect(parsed.maxCostUsd).toBe(DEFAULT_WORKFLOW_MAX_COST_USD);
    expect(parsed.enableCritic).toBe(true);
    expect(parsed.minPassScore).toBe(DEFAULT_WORKFLOW_MIN_PASS_SCORE);
    expect(parsed.maxReworkRounds).toBe(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS);
    expect(parsed.enableSummary).toBe(true);
    expect(parsed.maxContextTokens).toBe(DEFAULT_MAX_CONTEXT_TOKENS);
    expect(parsed.instruction).toBe('');
  });

  it('自动建章时套用嵌套默认值', () => {
    const parsed = createWorkflowRunSchema.parse({
      bookId: BOOK_ID,
      mode: 'outline_only',
      autoCreateChapters: { count: 2 },
      maxCostUsd: null,
    });

    expect(parsed.chapterIds).toBeUndefined();
    expect(parsed.autoCreateChapters).toEqual({
      volumeId: null,
      count: 2,
      titlePrefix: '第',
    });
    expect(parsed.maxCostUsd).toBeNull();
  });

  it('chapterIds 与 autoCreateChapters 必须且只能二选一', () => {
    const both = createWorkflowRunSchema.safeParse({
      bookId: BOOK_ID,
      mode: 'full_pipeline',
      chapterIds: [CHAPTER_ID],
      autoCreateChapters: { count: 1 },
    });
    expect(both.success).toBe(false);

    const neither = createWorkflowRunSchema.safeParse({
      bookId: BOOK_ID,
      mode: 'full_pipeline',
    });
    expect(neither.success).toBe(false);
    if (!neither.success) {
      expect(neither.error.issues.some((issue) => issue.path.includes('chapterIds'))).toBe(true);
    }
  });

  it('chapterIds 不允许重复', () => {
    const duplicated = createWorkflowRunSchema.safeParse({
      bookId: BOOK_ID,
      mode: 'write_chapters',
      chapterIds: [CHAPTER_ID, CHAPTER_ID],
    });
    expect(duplicated.success).toBe(false);
    if (!duplicated.success) {
      const issue = duplicated.error.issues.find((item) => item.path[0] === 'chapterIds');
      expect(issue?.message).toContain('重复');
      expect(issue?.path).toEqual(['chapterIds', 1]);
    }
  });

  it('chapterIds 数量受 MAX_WORKFLOW_CHAPTERS_PER_RUN 约束', () => {
    const makeIds = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      );

    expect(
      createWorkflowRunSchema.safeParse({
        bookId: BOOK_ID,
        mode: 'write_chapters',
        chapterIds: makeIds(MAX_WORKFLOW_CHAPTERS_PER_RUN),
      }).success,
    ).toBe(true);
    expect(
      createWorkflowRunSchema.safeParse({
        bookId: BOOK_ID,
        mode: 'write_chapters',
        chapterIds: makeIds(MAX_WORKFLOW_CHAPTERS_PER_RUN + 1),
      }).success,
    ).toBe(false);
    expect(
      createWorkflowRunSchema.safeParse({
        bookId: BOOK_ID,
        mode: 'write_chapters',
        chapterIds: [],
      }).success,
    ).toBe(false);
  });

  it('预算上限边界与可空语义', () => {
    const base = { bookId: BOOK_ID, mode: 'write_chapters', chapterIds: [CHAPTER_ID] };

    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: null }).success).toBe(true);
    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: MIN_WORKFLOW_MAX_COST_USD }).success).toBe(
      true,
    );
    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: MAX_WORKFLOW_MAX_COST_USD }).success).toBe(
      true,
    );
    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: 0 }).success).toBe(false);
    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: MAX_WORKFLOW_MAX_COST_USD + 1 }).success).toBe(
      false,
    );
    expect(createWorkflowRunSchema.safeParse({ ...base, maxCostUsd: '5' }).success).toBe(false);
  });

  it('拒绝未知模式、非法 UUID 与未知字段', () => {
    expect(
      createWorkflowRunSchema.safeParse({
        bookId: BOOK_ID,
        mode: 'auto',
        chapterIds: [CHAPTER_ID],
      }).success,
    ).toBe(false);
    expect(
      createWorkflowRunSchema.safeParse({
        bookId: 'book-1',
        mode: 'write_chapters',
        chapterIds: [CHAPTER_ID],
      }).success,
    ).toBe(false);
    expect(
      createWorkflowRunSchema.safeParse({
        bookId: BOOK_ID,
        mode: 'write_chapters',
        chapterIds: [CHAPTER_ID],
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('内联配置字段可覆盖默认值', () => {
    const parsed = createWorkflowRunSchema.parse({
      bookId: BOOK_ID,
      mode: 'full_pipeline',
      autoCreateChapters: { count: 1, volumeId: VOLUME_ID },
      enableCritic: false,
      minPassScore: 90,
      maxReworkRounds: 0,
      enableSummary: false,
      targetWords: 4000,
      maxContextTokens: 16_000,
      instruction: '多写对话',
    });

    expect(parsed.enableCritic).toBe(false);
    expect(parsed.minPassScore).toBe(90);
    expect(parsed.maxReworkRounds).toBe(0);
    expect(parsed.enableSummary).toBe(false);
    expect(parsed.targetWords).toBe(4000);
    expect(parsed.maxContextTokens).toBe(16_000);
    expect(parsed.instruction).toBe('多写对话');
  });
});

describe('resumeWorkflowRunSchema', () => {
  it('空对象表示保持原预算上限', () => {
    const parsed = resumeWorkflowRunSchema.parse({});
    expect(parsed.maxCostUsd).toBeUndefined();
  });

  it('支持上调预算与解除上限', () => {
    expect(resumeWorkflowRunSchema.parse({ maxCostUsd: 20 }).maxCostUsd).toBe(20);
    expect(resumeWorkflowRunSchema.parse({ maxCostUsd: null }).maxCostUsd).toBeNull();
    expect(
      resumeWorkflowRunSchema.safeParse({ maxCostUsd: MIN_WORKFLOW_MAX_COST_USD }).success,
    ).toBe(true);
  });

  it('拒绝越界预算与未知字段', () => {
    expect(resumeWorkflowRunSchema.safeParse({ maxCostUsd: 0 }).success).toBe(false);
    expect(
      resumeWorkflowRunSchema.safeParse({ maxCostUsd: MAX_WORKFLOW_MAX_COST_USD + 1 }).success,
    ).toBe(false);
    expect(resumeWorkflowRunSchema.safeParse({ budget: 10 }).success).toBe(false);
  });
});

describe('workflowStepDtoSchema', () => {
  it('接受完整步骤 DTO', () => {
    const parsed = workflowStepDtoSchema.parse(stepFixture);
    expect(parsed.id).toBe(STEP_ID);
    expect(parsed.status).toBe('completed');
    expect(parsed.stage).toBe('done');
    expect(parsed.criticPassed).toBe(true);
    expect(parsed.criticIssues).toEqual(['章末钩子略弱']);
  });

  it('拒绝未知字段与越界字段', () => {
    expect(workflowStepDtoSchema.safeParse({ ...stepFixture, extra: 1 }).success).toBe(false);
    expect(workflowStepDtoSchema.safeParse({ ...stepFixture, criticScore: 101 }).success).toBe(false);
    expect(workflowStepDtoSchema.safeParse({ ...stepFixture, criticScore: -1 }).success).toBe(false);
    expect(workflowStepDtoSchema.safeParse({ ...stepFixture, stepIndex: -1 }).success).toBe(false);
    expect(
      workflowStepDtoSchema.safeParse({ ...stepFixture, criticIssues: ['x'.repeat(501)] }).success,
    ).toBe(false);
    expect(
      workflowStepDtoSchema.safeParse({ ...stepFixture, chapterTitleSnapshot: '' }).success,
    ).toBe(false);
    expect(
      workflowStepDtoSchema.safeParse({ ...stepFixture, errorCode: 'WHATEVER' }).success,
    ).toBe(false);
  });

  it('允许未审稿 / 未写回的 null 字段', () => {
    const parsed = workflowStepDtoSchema.parse({
      ...stepFixture,
      status: 'pending',
      stage: 'idle',
      criticScore: null,
      criticPassed: null,
      criticSummary: null,
      criticIssues: [],
      backupRevisionId: null,
      startedAt: null,
      finishedAt: null,
    });
    expect(parsed.criticScore).toBeNull();
    expect(parsed.criticPassed).toBeNull();
    expect(parsed.startedAt).toBeNull();
  });

  it('旧 fixture 不传 blueprint / deslopReport 时自动补 null（Change 7 向后兼容）', () => {
    const parsed = workflowStepDtoSchema.parse(stepFixture);
    expect(parsed.blueprint).toBeNull();
    expect(parsed.deslopReport).toBeNull();
  });

  it('接受携带结构化蓝图与去味报告的步骤', () => {
    const parsed = workflowStepDtoSchema.parse({
      ...stepFixture,
      stage: 'blueprint_ready',
      blueprint: {
        chapterGoal: '抢在执法堂前拿到残卷',
        sceneBeats: ['潜入藏经阁', '与守阁长老周旋', '带着残卷脱身'],
        coreConflict: '残卷只有一份，师弟也在抢',
        turningPoint: '守阁长老其实早已识破并放行',
        foreshadowingHooks: ['长老袖口的旧伤'],
        characterStates: ['主角：灵力只剩三成'],
        endingHook: '残卷末尾写着主角的名字',
      },
      deslopReport: {
        applied: true,
        beforeClicheCount: 9,
        afterClicheCount: 1,
        matchedCliches: ['不由得', '深吸一口气'],
        scoreBefore: 12,
        scoreAfter: 88,
      },
    });
    expect(parsed.stage).toBe('blueprint_ready');
    expect(parsed.blueprint?.sceneBeats).toHaveLength(3);
    expect(parsed.deslopReport?.scoreAfter).toBe(88);
  });
});

describe('workflowRunSummaryDtoSchema / workflowRunDetailDtoSchema', () => {
  it('摘要 DTO 为缺失的配置字段补齐默认值', () => {
    const parsed = workflowRunSummaryDtoSchema.parse(summaryFixture);
    expect(parsed.config.enableCritic).toBe(true);
    expect(parsed.config.minPassScore).toBe(DEFAULT_WORKFLOW_MIN_PASS_SCORE);
    expect(parsed.config.maxReworkRounds).toBe(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS);
    expect(parsed.config.enableSummary).toBe(true);
    expect(parsed.config.maxContextTokens).toBe(DEFAULT_MAX_CONTEXT_TOKENS);
    expect(parsed.maxCostUsd).toBe(5);
    expect(parsed.pauseReason).toBeNull();
    // Change 7 新增摘要字段带默认值，旧 fixture 无需修改即可解析
    expect(parsed.template).toBe('standard');
    expect(parsed.blueprintApproved).toBe(false);
    expect(parsed.approvedAt).toBeNull();
  });

  it('摘要 DTO 接受 awaiting_approval 状态与已批准模板', () => {
    const parsed = workflowRunSummaryDtoSchema.parse({
      ...summaryFixture,
      status: 'awaiting_approval',
      template: 'blueprint_hitl',
      blueprintApproved: true,
      approvedAt: TS,
    });
    expect(parsed.status).toBe('awaiting_approval');
    expect(parsed.template).toBe('blueprint_hitl');
    expect(parsed.blueprintApproved).toBe(true);
    expect(parsed.approvedAt).toBe(TS);
  });

  it('摘要 DTO 拒绝未知字段与越界计数', () => {
    expect(workflowRunSummaryDtoSchema.safeParse({ ...summaryFixture, extra: 1 }).success).toBe(false);
    expect(workflowRunSummaryDtoSchema.safeParse({ ...summaryFixture, totalSteps: -1 }).success).toBe(
      false,
    );
    expect(workflowRunSummaryDtoSchema.safeParse({ ...summaryFixture, bookTitle: '' }).success).toBe(
      false,
    );
    expect(
      workflowRunSummaryDtoSchema.safeParse({ ...summaryFixture, status: 'waiting' }).success,
    ).toBe(false);
    expect(
      workflowRunSummaryDtoSchema.safeParse({ ...summaryFixture, pauseReason: 'OTHER' }).success,
    ).toBe(false);
  });

  it('详情 DTO = 摘要字段 + 有序步骤列表', () => {
    const parsed = workflowRunDetailDtoSchema.parse({
      ...summaryFixture,
      steps: [stepFixture, { ...stepFixture, id: CHAPTER_ID_2, stepIndex: 1 }],
    });
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.steps[1]?.stepIndex).toBe(1);
    expect(parsed.config.enableCritic).toBe(true);
  });

  it('详情 DTO 拒绝缺少 steps 或 steps 非数组', () => {
    expect(workflowRunDetailDtoSchema.safeParse(summaryFixture).success).toBe(false);
    expect(
      workflowRunDetailDtoSchema.safeParse({ ...summaryFixture, steps: 'nope' }).success,
    ).toBe(false);
  });
});

describe('workflowRunListQuerySchema', () => {
  it('空查询串套用分页默认值', () => {
    const parsed = workflowRunListQuerySchema.parse({});
    expect(parsed.page).toBe(PAGINATION.defaultPage);
    expect(parsed.pageSize).toBe(PAGINATION.defaultPageSize);
    expect(parsed.bookId).toBeUndefined();
    expect(parsed.status).toBeUndefined();
  });

  it('兼容 Fastify 的空字符串筛选参数', () => {
    const parsed = workflowRunListQuerySchema.parse({ bookId: '', status: '', template: '' });
    expect(parsed.bookId).toBeUndefined();
    expect(parsed.status).toBeUndefined();
    expect(parsed.template).toBeUndefined();
    expect(parsed.page).toBe(PAGINATION.defaultPage);
  });

  it('支持按工作流模板筛选', () => {
    const parsed = workflowRunListQuerySchema.parse({ template: 'viral_deslop' });
    expect(parsed.template).toBe('viral_deslop');
    expect(workflowRunListQuerySchema.safeParse({ template: 'auto_flow' }).success).toBe(false);
  });

  it('兼容数字字符串分页参数', () => {
    const parsed = workflowRunListQuerySchema.parse({
      bookId: BOOK_ID,
      status: 'paused',
      page: '2',
      pageSize: '50',
    });
    expect(parsed.page).toBe(2);
    expect(parsed.pageSize).toBe(50);
    expect(parsed.status).toBe('paused');
    expect(parsed.bookId).toBe(BOOK_ID);
  });

  it('拒绝越界分页、非法状态与未知查询参数', () => {
    expect(workflowRunListQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(workflowRunListQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(
      workflowRunListQuerySchema.safeParse({ pageSize: String(PAGINATION.maxPageSize) }).success,
    ).toBe(true);
    expect(workflowRunListQuerySchema.safeParse({ status: 'done' }).success).toBe(false);
    expect(workflowRunListQuerySchema.safeParse({ bookId: 'book-1' }).success).toBe(false);
    expect(workflowRunListQuerySchema.safeParse({ runId: RUN_ID }).success).toBe(false);
  });
});

describe('workflowRunListResponseSchema', () => {
  it('接受分页响应', () => {
    const parsed = workflowRunListResponseSchema.parse({
      items: [summaryFixture],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
  });

  it('拒绝负 total 与非法分页', () => {
    expect(
      workflowRunListResponseSchema.safeParse({ items: [], total: -1, page: 1, pageSize: 20 })
        .success,
    ).toBe(false);
    expect(
      workflowRunListResponseSchema.safeParse({ items: [], total: 0, page: 0, pageSize: 20 }).success,
    ).toBe(false);
    expect(
      workflowRunListResponseSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 0 }).success,
    ).toBe(false);
    expect(
      workflowRunListResponseSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 20, extra: 1 })
        .success,
    ).toBe(false);
  });
});

describe('workflowJobPayloadSchema', () => {
  it('仅承载 runId', () => {
    expect(workflowJobPayloadSchema.parse({ runId: RUN_ID }).runId).toBe(RUN_ID);
  });

  it('拒绝缺失 runId、非法 UUID 与冗余负载', () => {
    expect(workflowJobPayloadSchema.safeParse({}).success).toBe(false);
    expect(workflowJobPayloadSchema.safeParse({ runId: 'run-1' }).success).toBe(false);
    expect(workflowJobPayloadSchema.safeParse({ runId: RUN_ID, mode: 'write_chapters' }).success).toBe(
      false,
    );
  });
});

describe('workflowEventSchema', () => {
  const baseEvent = {
    type: 'workflow.running',
    runId: RUN_ID,
    bookId: BOOK_ID,
    status: 'running',
    timestamp: TS,
    totalSteps: 3,
    completedSteps: 1,
    failedSteps: 0,
    spentCostUsd: 0.0123,
    maxCostUsd: 5,
  };

  it('批次级事件为步骤字段补齐 null 默认值', () => {
    const parsed = workflowEventSchema.parse(baseEvent);
    expect(parsed.pauseReason).toBeNull();
    expect(parsed.stepId).toBeNull();
    expect(parsed.chapterId).toBeNull();
    expect(parsed.stepIndex).toBeNull();
    expect(parsed.stepStatus).toBeNull();
    expect(parsed.stepStage).toBeNull();
    expect(parsed.criticScore).toBeNull();
    expect(parsed.errorCode).toBeNull();
    expect(parsed.errorMessage).toBeNull();
  });

  it('步骤级事件填充步骤字段', () => {
    const parsed = workflowEventSchema.parse({
      ...baseEvent,
      type: 'workflow.step_updated',
      stepId: STEP_ID,
      chapterId: CHAPTER_ID,
      stepIndex: 0,
      stepStatus: 'running',
      stepStage: 'reviewing',
      criticScore: 68,
    });
    expect(parsed.type).toBe('workflow.step_updated');
    expect(parsed.stepId).toBe(STEP_ID);
    expect(parsed.stepStage).toBe('reviewing');
    expect(parsed.criticScore).toBe(68);
  });

  it('预算熔断暂停事件允许 maxCostUsd 为 null 并携带原因', () => {
    const parsed = workflowEventSchema.parse({
      ...baseEvent,
      type: 'workflow.paused',
      status: 'paused',
      maxCostUsd: null,
      pauseReason: 'BUDGET_EXCEEDED',
    });
    expect(parsed.pauseReason).toBe('BUDGET_EXCEEDED');
    expect(parsed.maxCostUsd).toBeNull();
  });

  it('拒绝非法事件类型、非法状态、越界评分与未知字段', () => {
    expect(workflowEventSchema.safeParse({ ...baseEvent, type: 'workflow.retry' }).success).toBe(false);
    expect(workflowEventSchema.safeParse({ ...baseEvent, status: 'waiting' }).success).toBe(false);
    expect(workflowEventSchema.safeParse({ ...baseEvent, criticScore: 101 }).success).toBe(false);
    expect(workflowEventSchema.safeParse({ ...baseEvent, completedSteps: -1 }).success).toBe(false);
    expect(workflowEventSchema.safeParse({ ...baseEvent, extra: 1 }).success).toBe(false);
    expect(workflowEventSchema.safeParse({ ...baseEvent, runId: 'run-1' }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                        Change 7 工作流模板与 HITL 契约                       */
/* -------------------------------------------------------------------------- */

describe('Change 7 声明式工作流模板目录', () => {
  it('5 套模板顺序、中文名与定义数量符合设计文档', () => {
    expect(WORKFLOW_TEMPLATES).toEqual([
      'standard',
      'deconstruct_imitate',
      'blueprint_hitl',
      'viral_deslop',
      'deep_audit',
    ]);
    expect(WORKFLOW_TEMPLATE_LABELS.standard).toBe('标准写书流水线');
    expect(WORKFLOW_TEMPLATE_LABELS.deconstruct_imitate).toBe('拆书仿写分段流');
    expect(WORKFLOW_TEMPLATE_LABELS.blueprint_hitl).toBe('蓝图人审协同流');
    expect(WORKFLOW_TEMPLATE_LABELS.viral_deslop).toBe('爆款节奏与去 AI 味流');
    expect(WORKFLOW_TEMPLATE_LABELS.deep_audit).toBe('深度四阶质检流');
    expect(WORKFLOW_TEMPLATE_DEFINITIONS).toHaveLength(WORKFLOW_TEMPLATES.length);

    for (const template of WORKFLOW_TEMPLATES) {
      expect(workflowTemplateSchema.safeParse(template).success).toBe(true);
    }
    expect(workflowTemplateSchema.safeParse('auto_flow').success).toBe(false);
  });

  it('元数据与模板枚举 100% 键对齐，且模板差异标记符合契约', () => {
    expect(WORKFLOW_TEMPLATE_DEFINITIONS.map((item) => item.id)).toEqual([
      ...WORKFLOW_TEMPLATES,
    ]);

    // 仅拆书仿写强制绑定参考蓝图
    expect(getWorkflowTemplateDefinition('standard').requiresBlueprint).toBe(false);
    expect(getWorkflowTemplateDefinition('deconstruct_imitate').requiresBlueprint).toBe(true);
    expect(getWorkflowTemplateDefinition('blueprint_hitl').requiresBlueprint).toBe(false);
    expect(getWorkflowTemplateDefinition('viral_deslop').requiresBlueprint).toBe(false);
    expect(getWorkflowTemplateDefinition('deep_audit').requiresBlueprint).toBe(false);

    // 仅蓝图人审协同流支持人工审核门禁
    expect(getWorkflowTemplateDefinition('blueprint_hitl').supportsApprovalGate).toBe(true);
    expect(getWorkflowTemplateDefinition('standard').supportsApprovalGate).toBe(false);
    expect(getWorkflowTemplateDefinition('deconstruct_imitate').supportsApprovalGate).toBe(false);
    expect(getWorkflowTemplateDefinition('viral_deslop').supportsApprovalGate).toBe(false);
    expect(getWorkflowTemplateDefinition('deep_audit').supportsApprovalGate).toBe(false);

    // 仅爆款去 AI 味流默认开启去味
    expect(getWorkflowTemplateDefinition('viral_deslop').enablesDeslopByDefault).toBe(true);
    expect(getWorkflowTemplateDefinition('standard').enablesDeslopByDefault).toBe(false);
    expect(getWorkflowTemplateDefinition('blueprint_hitl').enablesDeslopByDefault).toBe(false);
    expect(getWorkflowTemplateDefinition('deep_audit').enablesDeslopByDefault).toBe(false);

    for (const definition of WORKFLOW_TEMPLATE_DEFINITIONS) {
      expect(definition.name).toBe(WORKFLOW_TEMPLATE_LABELS[definition.id]);
      expect(definition.tagline.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(0);
      expect(definition.defaultMode).toBe('full_pipeline');
      expect(workflowTemplateDefinitionSchema.safeParse(definition).success).toBe(true);
    }
  });

  it('getWorkflowTemplateDefinition 对未知模板直接抛出（防止静默降级）', () => {
    type TemplateId = Parameters<typeof getWorkflowTemplateDefinition>[0];
    expect(() => getWorkflowTemplateDefinition('auto_flow' as TemplateId)).toThrow(/未知工作流模板/);
  });

  it('workflowTemplatesResponseSchema 接受 5 套模板目录并拒绝未知字段', () => {
    const parsed = workflowTemplatesResponseSchema.parse({
      templates: WORKFLOW_TEMPLATE_DEFINITIONS,
    });
    expect(parsed.templates).toHaveLength(5);
    expect(parsed.templates[0]?.id).toBe('standard');
    expect(parsed.templates[4]?.id).toBe('deep_audit');

    expect(workflowTemplatesResponseSchema.safeParse({ templates: [] }).success).toBe(true);
    expect(workflowTemplatesResponseSchema.safeParse({ templates: 'nope' }).success).toBe(false);
    expect(
      workflowTemplatesResponseSchema.safeParse({ templates: [], extra: 1 }).success,
    ).toBe(false);
    expect(
      workflowTemplatesResponseSchema.safeParse({
        templates: [{ ...WORKFLOW_TEMPLATE_DEFINITIONS[0], id: 'auto_flow' }],
      }).success,
    ).toBe(false);
  });
});

describe('Change 7 chapterBlueprintSchema', () => {
  const blueprintFixture = {
    chapterGoal: '在宗门大比中保住内门弟子身份',
    sceneBeats: ['晨练走火入魔', '药堂求丹被拒', '大比前夜补齐短板'],
    coreConflict: '灵石不够，师弟同样急需同一株凝血草',
    turningPoint: '药堂长老收下主角炼废的丹渣',
    foreshadowingHooks: ['丹渣里那道极细的金纹'],
    characterStates: ['主角：经脉暗伤未愈', '师弟：对主角起了疑心'],
    endingHook: '大比擂台上抽签抽到师弟',
  };

  it('接受完整蓝图并保留全部字段', () => {
    const parsed = chapterBlueprintSchema.parse(blueprintFixture);
    expect(parsed.chapterGoal).toBe(blueprintFixture.chapterGoal);
    expect(parsed.sceneBeats).toHaveLength(3);
    expect(parsed.foreshadowingHooks).toHaveLength(1);
    expect(parsed.characterStates).toHaveLength(2);
    expect(parsed.endingHook).toBe(blueprintFixture.endingHook);
  });

  it('缺省文本字段补空串、列表字段补空数组（仅 sceneBeats 必填）', () => {
    const parsed = chapterBlueprintSchema.parse({ sceneBeats: ['开场'] });
    expect(parsed.chapterGoal).toBe('');
    expect(parsed.coreConflict).toBe('');
    expect(parsed.turningPoint).toBe('');
    expect(parsed.foreshadowingHooks).toEqual([]);
    expect(parsed.characterStates).toEqual([]);
    expect(parsed.endingHook).toBe('');
    expect(chapterBlueprintSchema.safeParse({}).success).toBe(false);
  });

  it('裁剪首尾空白', () => {
    const parsed = chapterBlueprintSchema.parse({
      chapterGoal: '  夺回灵石  ',
      sceneBeats: ['  出手  '],
      endingHook: '  有人跟踪  ',
    });
    expect(parsed.chapterGoal).toBe('夺回灵石');
    expect(parsed.sceneBeats).toEqual(['出手']);
    expect(parsed.endingHook).toBe('有人跟踪');
  });

  it('拒绝越界节拍数、超长文本与未知字段', () => {
    expect(chapterBlueprintSchema.safeParse({ sceneBeats: [] }).success).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({
        sceneBeats: ['1', '2', '3', '4', '5', '6', '7'],
      }).success,
    ).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({
        sceneBeats: ['1', '2', '3', '4', '5', '6'],
      }).success,
    ).toBe(true);
    expect(
      chapterBlueprintSchema.safeParse({ sceneBeats: ['主'], chapterGoal: 'x'.repeat(601) }).success,
    ).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({
        sceneBeats: ['主'],
        foreshadowingHooks: Array.from({ length: 9 }, (_, index) => `伏笔${index}`),
      }).success,
    ).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({
        sceneBeats: ['主'],
        characterStates: Array.from({ length: 11 }, (_, index) => `状态${index}`),
      }).success,
    ).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({
        sceneBeats: ['主'],
        foreshadowingHooks: ['x'.repeat(301)],
      }).success,
    ).toBe(false);
    expect(
      chapterBlueprintSchema.safeParse({ sceneBeats: ['主'], mystery: '多余字段' }).success,
    ).toBe(false);
  });
});

describe('Change 7 workflowDeslopReportSchema', () => {
  const reportFixture = {
    applied: true,
    beforeClicheCount: 9,
    afterClicheCount: 2,
    matchedCliches: ['不由得', '空气中弥漫着诡异'],
    scoreBefore: 26,
    scoreAfter: 82,
  };

  it('接受完整去味报告并保留命中词表', () => {
    const parsed = workflowDeslopReportSchema.parse(reportFixture);
    expect(parsed.applied).toBe(true);
    expect(parsed.beforeClicheCount).toBe(9);
    expect(parsed.afterClicheCount).toBe(2);
    expect(parsed.matchedCliches).toHaveLength(2);
    expect(parsed.scoreBefore).toBe(26);
    expect(parsed.scoreAfter).toBe(82);
  });

  it('命中词表缺省为空数组', () => {
    const parsed = workflowDeslopReportSchema.parse({
      applied: false,
      beforeClicheCount: 0,
      afterClicheCount: 0,
      scoreBefore: 100,
      scoreAfter: 100,
    });
    expect(parsed.matchedCliches).toEqual([]);
  });

  it('拒绝越界评分、负命中数与超长词条', () => {
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, scoreBefore: -1 }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, scoreAfter: 101 }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, scoreAfter: 88.5 }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, beforeClicheCount: -1 }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({
        ...reportFixture,
        matchedCliches: Array.from({ length: 31 }, (_, index) => `词${index}`),
      }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, matchedCliches: ['x'.repeat(121)] })
        .success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, applied: 'yes' }).success,
    ).toBe(false);
    expect(
      workflowDeslopReportSchema.safeParse({ ...reportFixture, extra: 1 }).success,
    ).toBe(false);
  });
});

describe('Change 7 updateWorkflowStepBlueprintSchema / approveWorkflowRunSchema', () => {
  it('蓝图编辑请求必须包裹 blueprint 字段', () => {
    const parsed = updateWorkflowStepBlueprintSchema.parse({
      blueprint: {
        chapterGoal: '把反派的动机写透',
        sceneBeats: ['当面揭穿', '反派崩溃'],
      },
    });
    expect(parsed.blueprint.sceneBeats).toHaveLength(2);
    expect(updateWorkflowStepBlueprintSchema.safeParse({}).success).toBe(false);
    expect(
      updateWorkflowStepBlueprintSchema.safeParse({ blueprint: { sceneBeats: [] } }).success,
    ).toBe(false);
    expect(
      updateWorkflowStepBlueprintSchema.safeParse({
        blueprint: { sceneBeats: ['一场'] },
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('批准请求允许缺省 / 上调预算 / 解除上限', () => {
    expect(approveWorkflowRunSchema.parse({}).maxCostUsd).toBeUndefined();
    expect(approveWorkflowRunSchema.parse({ maxCostUsd: 20 }).maxCostUsd).toBe(20);
    expect(approveWorkflowRunSchema.parse({ maxCostUsd: null }).maxCostUsd).toBeNull();
    expect(
      approveWorkflowRunSchema.safeParse({ maxCostUsd: MIN_WORKFLOW_MAX_COST_USD }).success,
    ).toBe(true);
    expect(
      approveWorkflowRunSchema.safeParse({ maxCostUsd: MAX_WORKFLOW_MAX_COST_USD }).success,
    ).toBe(true);
    expect(approveWorkflowRunSchema.safeParse({ maxCostUsd: 0 }).success).toBe(false);
    expect(
      approveWorkflowRunSchema.safeParse({ maxCostUsd: MAX_WORKFLOW_MAX_COST_USD + 1 }).success,
    ).toBe(false);
    expect(approveWorkflowRunSchema.safeParse({ blueprint: {} }).success).toBe(false);
  });
});


/* -------------------------------------------------------------------------- */
/*                    Change 8 深度四阶质检流（deep_audit）契约                 */
/* -------------------------------------------------------------------------- */

describe('Change 8 deep_audit 模板与编辑 / 记忆校准阶段', () => {
  it('第 5 套模板 deep_audit 的元数据与差异标记符合契约', () => {
    const definition = getWorkflowTemplateDefinition('deep_audit');
    expect(definition.id).toBe('deep_audit');
    expect(definition.name).toBe('深度四阶质检流');
    expect(definition.tagline).toBe('执笔→精修→五维审校→记忆账本');
    expect(definition.description).toContain('记忆管家');
    expect(definition.requiresBlueprint).toBe(false);
    expect(definition.supportsApprovalGate).toBe(false);
    expect(definition.enablesDeslopByDefault).toBe(false);
    expect(definition.defaultMode).toBe('full_pipeline');
    // 既有 4 套模板顺序零改动
    expect(WORKFLOW_TEMPLATE_DEFINITIONS.slice(0, 4).map((item) => item.id)).toEqual([
      'standard',
      'deconstruct_imitate',
      'blueprint_hitl',
      'viral_deslop',
    ]);
  });

  it('editing 紧随 writing、reconciling 紧随 summarizing', () => {
    const stages = [...WORKFLOW_STEP_STAGES];
    expect(stages.indexOf('editing')).toBe(stages.indexOf('writing') + 1);
    expect(stages.indexOf('reconciling')).toBe(stages.indexOf('summarizing') + 1);
    expect(WORKFLOW_STEP_STAGE_LABELS.editing).toBe('编辑精修');
    expect(WORKFLOW_STEP_STAGE_LABELS.reconciling).toBe('记忆校准');
    expect(workflowStepStageSchema.safeParse('editing').success).toBe(true);
    expect(workflowStepStageSchema.safeParse('reconciling').success).toBe(true);
  });
});

describe('Change 8 workflowAuditDimensionsSchema / workflowAuditReportSchema', () => {
  const dimensionsFixture = {
    consistency: 88,
    pacing: 76,
    characterVoice: 92,
    hookStrength: 81,
    proseQuality: 85,
  };

  const reportFixture = {
    overallScore: 84,
    passed: true,
    dimensions: dimensionsFixture,
    summary: '整体一致性与人物口吻优秀，中段节奏略拖。',
    issues: ['第二拍对话信息量偏低'],
    ledgerUpdatesCount: 3,
  };

  it('五个维度中文标签与 schema 键 100% 对齐', () => {
    expect(Object.keys(WORKFLOW_AUDIT_DIMENSION_LABELS)).toEqual([
      'consistency',
      'pacing',
      'characterVoice',
      'hookStrength',
      'proseQuality',
    ]);
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.consistency).toBe('设定一致性');
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.pacing).toBe('叙事节奏');
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.characterVoice).toBe('人物口吻');
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.hookStrength).toBe('钩子张力');
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.proseQuality).toBe('文笔质感');
  });

  it('接受完整五维审校报告', () => {
    const parsed = workflowAuditReportSchema.parse(reportFixture);
    expect(parsed.overallScore).toBe(84);
    expect(parsed.passed).toBe(true);
    expect(parsed.dimensions.hookStrength).toBe(81);
    expect(parsed.summary).toContain('节奏');
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.ledgerUpdatesCount).toBe(3);
  });

  it('summary / issues / ledgerUpdatesCount 缺省补默认值', () => {
    const parsed = workflowAuditReportSchema.parse({
      overallScore: 0,
      passed: false,
      dimensions: {
        consistency: 0,
        pacing: 0,
        characterVoice: 0,
        hookStrength: 0,
        proseQuality: 0,
      },
    });
    expect(parsed.summary).toBe('');
    expect(parsed.issues).toEqual([]);
    expect(parsed.ledgerUpdatesCount).toBe(0);
  });

  it('拒绝越界维度分、缺失维度、负账本计数与未知字段', () => {
    expect(
      workflowAuditDimensionsSchema.safeParse({ ...dimensionsFixture, consistency: 101 }).success,
    ).toBe(false);
    expect(
      workflowAuditDimensionsSchema.safeParse({ ...dimensionsFixture, pacing: -1 }).success,
    ).toBe(false);
    expect(
      workflowAuditDimensionsSchema.safeParse({ ...dimensionsFixture, proseQuality: 88.5 }).success,
    ).toBe(false);
    expect(
      workflowAuditDimensionsSchema.safeParse({
        consistency: 80,
        pacing: 80,
        characterVoice: 80,
        hookStrength: 80,
      }).success,
    ).toBe(false);
    expect(
      workflowAuditDimensionsSchema.safeParse({ ...dimensionsFixture, extra: 1 }).success,
    ).toBe(false);

    expect(workflowAuditReportSchema.safeParse({ ...reportFixture, overallScore: 101 }).success).toBe(
      false,
    );
    expect(
      workflowAuditReportSchema.safeParse({ ...reportFixture, ledgerUpdatesCount: -1 }).success,
    ).toBe(false);
    expect(
      workflowAuditReportSchema.safeParse({ ...reportFixture, summary: 'x'.repeat(2001) }).success,
    ).toBe(false);
    expect(
      workflowAuditReportSchema.safeParse({ ...reportFixture, issues: ['x'.repeat(501)] }).success,
    ).toBe(false);
    expect(workflowAuditReportSchema.safeParse({ ...reportFixture, extra: 1 }).success).toBe(false);
  });

  it('workflowStepDtoSchema.auditReport 缺省为 null（旧数据 100% 向后兼容）', () => {
    const legacy = workflowStepDtoSchema.parse(stepFixture);
    expect(legacy.auditReport).toBeNull();
    expect(legacy.deslopReport).toBeNull();
    expect(legacy.blueprint).toBeNull();
  });

  it('deep_audit 步骤可携带五维审校报告与 editing / reconciling 阶段', () => {
    const parsed = workflowStepDtoSchema.parse({
      ...stepFixture,
      stage: 'reconciling',
      auditReport: reportFixture,
    });
    expect(parsed.stage).toBe('reconciling');
    expect(parsed.auditReport?.overallScore).toBe(84);
    expect(parsed.auditReport?.dimensions.proseQuality).toBe(85);
    expect(parsed.auditReport?.ledgerUpdatesCount).toBe(3);
  });
});
