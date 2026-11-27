import {
  WORKFLOW_SSE_EVENT_NAMES,
  workflowEventSchema,
  type ApiError,
  type ChapterBlueprint,
  type ReferenceBlueprintData,
  type ReferencePlatform,
  type WorkflowEvent,
  type WorkflowRunDetailDto,
  type WorkflowRunListResponse,
  type WorkflowStepDto,
  type WorkflowTemplatesResponse,
} from '@fanxiaoshuo/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer, type TestServerContext } from './helpers/in-memory.js';
import { bindRole, seedProviderAndModel } from './helpers/ai-fixtures.js';
import { createBook, createChapter, createVolume } from './helpers/book-fixtures.js';
import type { WorkflowRunRecord, WorkflowStepRecord } from '../repositories/types.js';
import { requiredWorkflowRolesForTemplate } from '../routes/workflows.js';

/**
 * Change 4 Wave 3A：`/api/v1/workflows` 批量流水线集成测试。
 *
 * 全部通过 `app.inject()` 覆盖（SSE 端点使用真实监听端口 + `fetch` 流式读取），
 * 无 Docker / PostgreSQL / Redis 依赖。
 */

const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 绑定全部 4 个写书角色（默认 mock 模型）。 */
async function bindAllRoles(context: TestServerContext): Promise<string> {
  const seeded = await seedProviderAndModel(context);
  for (const role of ['showrunner', 'writer', 'critic', 'lorekeeper'] as const) {
    await bindRole(context, role, seeded.modelId);
  }
  return seeded.modelId;
}

/** 直接改写内存批次（模拟 Worker 推进后的状态）。 */
function patchRun(
  context: TestServerContext,
  runId: string,
  patch: Partial<WorkflowRunRecord>,
): void {
  const state = context.store.state.workflowRuns;
  const current = state.get(runId);
  if (!current) {
    throw new Error(`批次不存在：${runId}`);
  }
  state.set(runId, { ...current, ...patch });
}

/** 直接改写内存步骤（模拟 Worker 推进后的状态）。 */
function patchStep(
  context: TestServerContext,
  runId: string,
  stepId: string,
  patch: Partial<WorkflowStepRecord>,
): void {
  const steps = context.store.state.workflowSteps.get(runId);
  if (!steps) {
    throw new Error(`批次步骤不存在：${runId}`);
  }
  context.store.state.workflowSteps.set(
    runId,
    steps.map((step) => (step.id === stepId ? { ...step, ...patch } : step)),
  );
}

/** 读取内存中完整批次状态（含有序步骤，保留 Date 类型）。 */
function readRun(
  context: TestServerContext,
  runId: string,
): WorkflowRunRecord & { steps: WorkflowStepRecord[] } {
  const run = context.store.state.workflowRuns.get(runId);
  if (!run) {
    throw new Error(`批次不存在：${runId}`);
  }
  return { ...run, steps: [...(context.store.state.workflowSteps.get(runId) ?? [])] };
}

describe('/api/v1/workflows/runs 创建与查询', () => {
  let context: TestServerContext | null = null;

  afterEach(async () => {
    await context?.app.close();
    context = null;
  });

  it('选定已有章节创建 full_pipeline 批次：201 + 入队 + 广播 workflow.queued', async () => {
    context = await createTestServer();
    const modelId = await bindAllRoles(context);
    expect(modelId).toBeTruthy();

    const book = await createBook(context.app, { title: '长夜行舟' });
    const volume = await createVolume(context.app, book.id, { title: '第一卷' });
    const first = await createChapter(context.app, book.id, {
      title: '第一章 启程',
      volumeId: volume.id,
    });
    const second = await createChapter(context.app, book.id, {
      title: '第二章 夜谈',
      volumeId: volume.id,
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'full_pipeline',
        chapterIds: [first.id, second.id],
        maxCostUsd: 3.5,
        minPassScore: 80,
        maxReworkRounds: 2,
        instruction: '保持冷峻克制的文风。',
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.bookId).toBe(book.id);
    expect(body.bookTitle).toBe('长夜行舟');
    expect(body.mode).toBe('full_pipeline');
    expect(body.status).toBe('queued');
    expect(body.totalSteps).toBe(2);
    expect(body.completedSteps).toBe(0);
    expect(body.failedSteps).toBe(0);
    expect(body.maxCostUsd).toBe(3.5);
    expect(body.spentCostUsd).toBe(0);
    expect(body.pauseRequested).toBe(false);
    expect(body.cancelRequested).toBe(false);
    expect(body.config).toMatchObject({
      enableCritic: true,
      enableSummary: true,
      minPassScore: 80,
      maxReworkRounds: 2,
      instruction: '保持冷峻克制的文风。',
    });
    // strictObject：config 不得混入 bookId / mode / chapterIds 等非配置字段
    expect(Object.keys(body.config).sort()).toEqual([
      'enableCritic',
      'enableDeslop',
      'enableSummary',
      'instruction',
      'maxContextTokens',
      'maxReworkRounds',
      'minPassScore',
      'platformFlavor',
      'referenceBlueprintId',
      'segmentCount',
      'template',
    ]);

    expect(body.steps).toHaveLength(2);
    expect(body.steps.map((step) => step.stepIndex)).toEqual([0, 1]);
    expect(body.steps.map((step) => step.chapterId)).toEqual([first.id, second.id]);
    expect(body.steps.map((step) => step.chapterTitleSnapshot)).toEqual([
      '第一章 启程',
      '第二章 夜谈',
    ]);
    expect(body.steps.every((step) => step.status === 'pending')).toBe(true);
    expect(body.steps.every((step) => step.stage === 'idle')).toBe(true);
    expect(body.steps.every((step) => step.criticScore === null)).toBe(true);
    expect(body.steps.every((step) => step.criticIssues.length === 0)).toBe(true);

    expect(context.workflowQueue.enqueued).toEqual([body.id]);
    expect(context.workflowEventBus.published).toHaveLength(1);
    expect(context.workflowEventBus.published[0]).toMatchObject({
      type: 'workflow.queued',
      runId: body.id,
      bookId: book.id,
      status: 'queued',
      totalSteps: 2,
      spentCostUsd: 0,
      maxCostUsd: 3.5,
    });
  });

  it('必需角色未绑定模型时 409 拒绝，且不残留孤立批次', async () => {
    context = await createTestServer();
    const book = await createBook(context.app, { title: '未绑定的世界' });
    const chapter = await createChapter(context.app, book.id, { title: '第一章' });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'full_pipeline',
        chapterIds: [chapter.id],
        enableCritic: true,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('AGENT_ROLE_UNBOUND');
    expect(context.store.state.workflowRuns.size).toBe(0);
    expect(context.store.state.workflowSteps.size).toBe(0);
    expect(context.workflowQueue.enqueued).toHaveLength(0);
  });

  it('关闭审稿与摘要时仅要求 showrunner + writer', async () => {
    context = await createTestServer();
    const seeded = await seedProviderAndModel(context);
    await bindRole(context, 'showrunner', seeded.modelId);
    await bindRole(context, 'writer', seeded.modelId);

    const book = await createBook(context.app, { title: '极简管线' });
    const chapter = await createChapter(context.app, book.id, { title: '第一章' });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'full_pipeline',
        chapterIds: [chapter.id],
        enableCritic: false,
        enableSummary: false,
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.config.enableCritic).toBe(false);
    expect(body.config.enableSummary).toBe(false);
  });

  it('autoCreateChapters 自动建章（分卷 + 标题前缀）并生成有序步骤', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const book = await createBook(context.app, { title: '自动建章' });
    const volume = await createVolume(context.app, book.id, { title: '第一卷' });
    // 书内已有 1 章 → 自动建章应从第 2 章开始编号
    await createChapter(context.app, book.id, { title: '第一章', volumeId: volume.id });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'write_chapters',
        autoCreateChapters: { volumeId: volume.id, count: 3, titlePrefix: '第' },
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.totalSteps).toBe(3);
    expect(body.steps.map((step) => step.chapterTitleSnapshot)).toEqual([
      '第2章',
      '第3章',
      '第4章',
    ]);

    const created = context.store.state.chapters;
    for (const step of body.steps) {
      const chapter = created.get(step.chapterId);
      expect(chapter).toBeDefined();
      expect(chapter?.bookId).toBe(book.id);
      expect(chapter?.volumeId).toBe(volume.id);
      expect(chapter?.status).toBe('outline');
    }
  });

  it('autoCreateChapters 支持非「第」前缀的标题拼接', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const book = await createBook(context.app, { title: '前缀拼接' });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'write_chapters',
        enableCritic: false,
        enableSummary: false,
        autoCreateChapters: { count: 2, titlePrefix: '外传' },
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.steps.map((step) => step.chapterTitleSnapshot)).toEqual(['外传 1', '外传 2']);
  });

  it('书籍不存在 / 章节跨书 / 分卷跨书分别返回 404 与 409', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const first = await createBook(context.app, { title: '甲书' });
    const second = await createBook(context.app, { title: '乙书' });
    const foreignChapter = await createChapter(context.app, second.id, { title: '乙书第一章' });
    const foreignVolume = await createVolume(context.app, second.id, { title: '乙卷' });

    const missingBook = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: { bookId: UNKNOWN_ID, mode: 'outline_only', chapterIds: [foreignChapter.id] },
    });
    expect(missingBook.statusCode).toBe(404);
    expect(missingBook.json<ApiError>().code).toBe('BOOK_NOT_FOUND');

    const crossBookChapter = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: { bookId: first.id, mode: 'outline_only', chapterIds: [foreignChapter.id] },
    });
    expect(crossBookChapter.statusCode).toBe(409);
    expect(crossBookChapter.json<ApiError>().code).toBe('CONFLICT');

    const crossBookVolume = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: first.id,
        mode: 'write_chapters',
        autoCreateChapters: { volumeId: foreignVolume.id, count: 1 },
      },
    });
    expect(crossBookVolume.statusCode).toBe(409);
    expect(crossBookVolume.json<ApiError>().code).toBe('CONFLICT');
  });

  it('列表支持状态筛选与分页，详情步骤按 stepIndex 升序', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const book = await createBook(context.app, { title: '分页之书' });
    const first = await createChapter(context.app, book.id, { title: '第一章' });
    const second = await createChapter(context.app, book.id, { title: '第二章' });

    const createdIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/workflows/runs',
        payload: {
          bookId: book.id,
          mode: 'outline_only',
          chapterIds: [second.id, first.id],
        },
      });
      expect(response.statusCode).toBe(201);
      createdIds.push(response.json<WorkflowRunDetailDto>().id);
    }
    // 第 2 个批次置为 paused 以验证状态筛选
    patchRun(context, createdIds[1] as string, { status: 'paused' });

    const all = await context.app.inject({ method: 'GET', url: '/api/v1/workflows/runs' });
    expect(all.statusCode).toBe(200);
    const allBody = all.json<WorkflowRunListResponse>();
    expect(allBody.total).toBe(3);
    expect(allBody.page).toBe(1);
    expect(allBody.pageSize).toBe(20);
    // createdAt DESC：最后创建的批次排在最前
    expect(allBody.items[0]?.id).toBe(createdIds[2]);
    expect(allBody.items.every((item) => item.bookTitle === '分页之书')).toBe(true);

    const paged = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/runs?page=2&pageSize=2',
    });
    const pagedBody = paged.json<WorkflowRunListResponse>();
    expect(pagedBody.total).toBe(3);
    expect(pagedBody.page).toBe(2);
    expect(pagedBody.items).toHaveLength(1);

    const paused = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/runs?status=paused',
    });
    const pausedBody = paused.json<WorkflowRunListResponse>();
    expect(pausedBody.total).toBe(1);
    expect(pausedBody.items[0]?.id).toBe(createdIds[1]);

    const emptyStatus = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/runs?status=&bookId=',
    });
    expect(emptyStatus.statusCode).toBe(200);
    expect(emptyStatus.json<WorkflowRunListResponse>().total).toBe(3);

    const detail = await context.app.inject({
      method: 'GET',
      url: `/api/v1/workflows/runs/${createdIds[0]}`,
    });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json<WorkflowRunDetailDto>();
    expect(detailBody.steps.map((step) => step.chapterId)).toEqual([second.id, first.id]);
    expect(detailBody.steps.map((step) => step.stepIndex)).toEqual([0, 1]);

    const missing = await context.app.inject({
      method: 'GET',
      url: `/api/v1/workflows/runs/${UNKNOWN_ID}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ApiError>().code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});

describe('/api/v1/workflows/runs 生命周期控制', () => {
  let context: TestServerContext | null = null;

  afterEach(async () => {
    await context?.app.close();
    context = null;
  });

  async function createRun(
    serverContext: TestServerContext,
    overrides: Record<string, unknown> = {},
  ): Promise<WorkflowRunDetailDto> {
    const book = await createBook(serverContext.app, { title: '控制台之书' });
    const first = await createChapter(serverContext.app, book.id, { title: '第一章' });
    const second = await createChapter(serverContext.app, book.id, { title: '第二章' });
    const response = await serverContext.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: {
        bookId: book.id,
        mode: 'write_chapters',
        chapterIds: [first.id, second.id],
        ...overrides,
      },
    });
    if (response.statusCode !== 201) {
      throw new Error(`创建批次失败：${response.statusCode} ${response.body}`);
    }
    return response.json<WorkflowRunDetailDto>();
  }

  it('pause：queued 立即转 paused 并广播 workflow.paused', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/pause`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('paused');
    expect(body.pauseReason).toBe('USER_PAUSED');
    expect(body.pauseRequested).toBe(false);
    expect(context.workflowEventBus.published.at(-1)).toMatchObject({
      type: 'workflow.paused',
      runId: run.id,
      pauseReason: 'USER_PAUSED',
    });
  });

  it('pause：running 仅置 pauseRequested，不广播暂停事件', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    patchRun(context, run.id, { status: 'running' });
    const before = context.workflowEventBus.published.length;

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/pause`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('running');
    expect(body.pauseRequested).toBe(true);
    expect(body.pauseReason).toBeNull();
    expect(context.workflowEventBus.published).toHaveLength(before);
  });

  it('pause：终态批次返回 409 WORKFLOW_INVALID_STATE', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    patchRun(context, run.id, { status: 'completed' });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/pause`,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');
  });

  it('resume：未上调预算时 402 BUDGET_EXCEEDED，上调后重置失败步骤并重新入队', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context, { maxCostUsd: 1 });
    const steps = readRun(context, run.id).steps;

    patchRun(context, run.id, {
      status: 'paused',
      pauseReason: 'BUDGET_EXCEEDED',
      spentCostUsd: 1,
      completedSteps: 1,
      failedSteps: 1,
      finishedAt: new Date('2025-01-02T00:00:00.000Z'),
    });
    patchStep(context, run.id, steps[0]!.id, { status: 'completed', stage: 'done' });
    patchStep(context, run.id, steps[1]!.id, {
      status: 'failed',
      stage: 'writing',
      errorCode: 'UPSTREAM_ERROR',
      errorMessage: '上游 500',
      finishedAt: new Date('2025-01-02T00:00:00.000Z'),
    });

    const blocked = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/resume`,
      payload: {},
    });
    expect(blocked.statusCode).toBe(402);
    expect(blocked.json<ApiError>().code).toBe('BUDGET_EXCEEDED');

    const before = context.workflowQueue.enqueued.length;
    const resumed = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/resume`,
      payload: { maxCostUsd: 8 },
    });

    expect(resumed.statusCode).toBe(200);
    const body = resumed.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('queued');
    expect(body.maxCostUsd).toBe(8);
    expect(body.pauseReason).toBeNull();
    expect(body.failedSteps).toBe(0);
    expect(body.finishedAt).toBeNull();
    // completed 步骤原样保留（断点续跑不重复消耗 Token）
    expect(body.steps[0]?.status).toBe('completed');
    expect(body.steps[0]?.stage).toBe('done');
    // failed 步骤重置为 pending
    expect(body.steps[1]?.status).toBe('pending');
    expect(body.steps[1]?.stage).toBe('idle');
    expect(body.steps[1]?.errorCode).toBeNull();
    expect(body.steps[1]?.errorMessage).toBeNull();
    expect(body.steps[1]?.finishedAt).toBeNull();

    expect(context.workflowQueue.enqueued).toHaveLength(before + 1);
    expect(context.workflowEventBus.published.at(-1)).toMatchObject({
      type: 'workflow.queued',
      runId: run.id,
    });
  });

  it('resume：非 paused / failed 状态返回 409', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/resume`,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');
  });

  it('resume：角色模型被解绑后拒绝续跑', async () => {
    context = await createTestServer();
    const seeded = await seedProviderAndModel(context);
    await bindRole(context, 'writer', seeded.modelId);
    const run = await createRun(context, { enableCritic: false, enableSummary: false });

    // 删除角色绑定：内存态直接清理
    context.store.state.roles.delete('writer');
    patchRun(context, run.id, { status: 'paused' });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/resume`,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('AGENT_ROLE_UNBOUND');
  });

  it('cancel：queued 批次立即收敛 cancelled 且未完成步骤置 skipped', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    const steps = readRun(context, run.id).steps;
    patchStep(context, run.id, steps[0]!.id, { status: 'completed', stage: 'done' });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/cancel`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('cancelled');
    expect(body.cancelRequested).toBe(true);
    expect(body.finishedAt).not.toBeNull();
    expect(body.steps[0]?.status).toBe('completed');
    expect(body.steps[1]?.status).toBe('skipped');
    expect(context.workflowEventBus.published.at(-1)).toMatchObject({
      type: 'workflow.cancelled',
      runId: run.id,
    });
  });

  it('cancel：running 批次仅置 cancelRequested；终态批次 409', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    patchRun(context, run.id, { status: 'running' });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/cancel`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('running');
    expect(body.cancelRequested).toBe(true);

    patchRun(context, run.id, { status: 'completed' });
    const terminal = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/cancel`,
    });
    expect(terminal.statusCode).toBe(409);
    expect(terminal.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');
  });

  it('retryStep：仅重置失败步骤、递减 failedSteps 并重新入队', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    const steps = readRun(context, run.id).steps;
    patchRun(context, run.id, {
      status: 'failed',
      failedSteps: 1,
      errorCode: 'UPSTREAM_ERROR',
      errorMessage: '上游失败',
      finishedAt: new Date('2025-01-02T00:00:00.000Z'),
    });
    patchStep(context, run.id, steps[0]!.id, { status: 'completed', stage: 'done' });
    patchStep(context, run.id, steps[1]!.id, {
      status: 'failed',
      stage: 'reviewing',
      errorCode: 'UPSTREAM_ERROR',
      errorMessage: '上游失败',
      finishedAt: new Date('2025-01-02T00:00:00.000Z'),
    });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/steps/${steps[1]!.id}/retry`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('queued');
    expect(body.failedSteps).toBe(0);
    expect(body.errorCode).toBeNull();
    expect(body.errorMessage).toBeNull();
    expect(body.finishedAt).toBeNull();
    expect(body.steps[0]?.status).toBe('completed');
    expect(body.steps[1]?.status).toBe('pending');
    expect(body.steps[1]?.stage).toBe('idle');
    expect(body.steps[1]?.errorCode).toBeNull();
    expect(context.workflowQueue.enqueued).toHaveLength(2);
  });

  it('retryStep：步骤不存在 404、状态不合法 409', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const run = await createRun(context);
    const steps = readRun(context, run.id).steps;

    const missingStep = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/steps/${UNKNOWN_ID}/retry`,
    });
    expect(missingStep.statusCode).toBe(404);
    expect(missingStep.json<ApiError>().code).toBe('WORKFLOW_STEP_NOT_FOUND');

    patchRun(context, run.id, { status: 'failed' });
    const notFailedStep = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/steps/${steps[0]!.id}/retry`,
    });
    expect(notFailedStep.statusCode).toBe(409);
    expect(notFailedStep.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');

    patchRun(context, run.id, { status: 'running' });
    patchStep(context, run.id, steps[0]!.id, { status: 'failed' });
    const notFailedRun = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/steps/${steps[0]!.id}/retry`,
    });
    expect(notFailedRun.statusCode).toBe(409);
    expect(notFailedRun.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');
  });

  it('delete：终态批次 204，活跃批次 409 WORKFLOW_RUN_ACTIVE，不存在 404', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const active = await createRun(context);

    const blocked = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/workflows/runs/${active.id}`,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<ApiError>().code).toBe('WORKFLOW_RUN_ACTIVE');

    patchRun(context, active.id, { status: 'cancelled' });
    const removed = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/workflows/runs/${active.id}`,
    });
    expect(removed.statusCode).toBe(204);
    expect(removed.body).toBe('');
    expect(context.store.state.workflowRuns.has(active.id)).toBe(false);
    expect(context.store.state.workflowSteps.has(active.id)).toBe(false);

    const missing = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/workflows/runs/${UNKNOWN_ID}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ApiError>().code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });

  it('入队失败时返回 503 QUEUE_UNAVAILABLE（批次已落盘可续跑）', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const book = await createBook(context.app, { title: '队列抖动' });
    const chapter = await createChapter(context.app, book.id, { title: '第一章' });
    context.workflowQueue.failNext = new Error('redis down');

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload: { bookId: book.id, mode: 'outline_only', chapterIds: [chapter.id] },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json<ApiError>().code).toBe('QUEUE_UNAVAILABLE');
    expect(context.store.state.workflowRuns.size).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/*            Change 7：模板目录、蓝图人审与去味参数归一（任务 4.2）            */
/* -------------------------------------------------------------------------- */

/** 合法的拆书蓝图数据（满足 `referenceBlueprintDataSchema`）。 */
const REFERENCE_BLUEPRINT_DATA: ReferenceBlueprintData = {
  goldenThreeChapters: {
    openingHook: '开篇以当众废柴判定制造身份落差。',
    chapter1Goal: '交代主角被低估的处境并抛出退婚悬念。',
    chapter2Goal: '加压：对手当众羞辱，主角首次露出底牌。',
    chapter3Goal: '完成第一次反打闭环并埋下更高层敌人。',
    pacingCurve: '压抑 → 加压 → 爆发 → 更大悬念。',
  },
  styleDna: {
    pov: '第三人称限知视角',
    sentenceRhythm: '短句为主，动作与对话交替推进',
    dialogueRatio: '对话约 40%',
    emotionalTone: '前两章压抑，第三章转向爆发式爽感',
    signatureTechniques: ['章末悬念', '对比反打'],
    forbiddenCliches: ['命运的安排'],
  },
  conflictPattern: {
    coreLoop: '轻视 → 压制 → 反打 → 升级',
    hookDensity: '每章 2–3 个钩子',
    payoffStyle: '每两章兑现一次小爽点',
    cliffhangerFormula: '危机逼近 + 身份底牌悬念',
  },
  characterArchetypes: [
    {
      roleType: '被低估的少年',
      traits: '冷静克制，擅长隐藏真实实力',
      dynamicWithProtagonist: '镜像对手，推动主角不断升级',
    },
  ],
  promptDirective: '采用短句节奏，章末留钩子，禁止照搬原著人名与具体桥段。',
};

/** 直接落一条拆书蓝图（绕过 Mock 模型拆书链路）。 */
async function seedReferenceBlueprint(
  context: TestServerContext,
  options: { platformFlavor?: ReferencePlatform } = {},
): Promise<string> {
  const blueprint = await context.store.referenceLibrary.createBlueprint({
    referenceBookId: null,
    title: '剑起长安 · 拆书蓝图',
    platformFlavor: options.platformFlavor ?? 'fanqie',
    genre: '玄幻',
    summary: '快节奏复仇爽文：三章内完成轻视、压制、反打与升级闭环。',
    blueprint: REFERENCE_BLUEPRINT_DATA,
    analyzedChapters: 3,
    modelRef: 'mock-provider/mock-model',
    inputTokens: 1200,
    outputTokens: 600,
    estimatedCostUsd: 0.12,
  });
  return blueprint.id;
}

/** 构造合法的结构化章节蓝图（可覆盖部分字段）。 */
function makeChapterBlueprint(overrides: Partial<ChapterBlueprint> = {}): ChapterBlueprint {
  return {
    chapterGoal: '本章完成第一次反打并抛出更大悬念',
    sceneBeats: ['开场当众判定废柴', '家族长老施压', '主角第一次动用神秘剑意'],
    coreConflict: '主角与家族长老的资源分配冲突',
    turningPoint: '主角亮出隐藏已久的剑意',
    foreshadowingHooks: ['神秘剑碑上的裂痕'],
    characterStates: ['主角：隐忍但已起杀心'],
    endingHook: '更高层的敌人注意到剑意波动',
    ...overrides,
  };
}

describe('/api/v1/workflows 模板目录与 HITL 审核', () => {
  let context: TestServerContext | null = null;

  afterEach(async () => {
    await context?.app.close();
    context = null;
  });

  /** 创建一个可执行的批次（默认 standard 模板，2 个已有章节）。 */
  async function postRun(
    serverContext: TestServerContext,
    payload: Record<string, unknown>,
  ) {
    return serverContext.app.inject({
      method: 'POST',
      url: '/api/v1/workflows/runs',
      payload,
    });
  }

  /** 建书 + 2 章，返回可复用的创建载荷片段。 */
  async function seedBookChapters(
    serverContext: TestServerContext,
    title: string,
  ): Promise<{ bookId: string; chapterIds: string[] }> {
    const book = await createBook(serverContext.app, { title });
    const first = await createChapter(serverContext.app, book.id, { title: '第一章' });
    const second = await createChapter(serverContext.app, book.id, { title: '第二章' });
    return { bookId: book.id, chapterIds: [first.id, second.id] };
  }

  /* ------------------------------ 模板目录 ------------------------------ */
  it('GET /workflows/templates 返回 5 套模板声明式元数据（含 deep_audit）', async () => {
    context = await createTestServer();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/templates',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowTemplatesResponse>();
    expect(body.templates.map((template) => template.id)).toEqual([
      'standard',
      'deconstruct_imitate',
      'blueprint_hitl',
      'viral_deslop',
      'deep_audit',
    ]);
    expect(body.templates[0]).toMatchObject({
      requiresBlueprint: false,
      supportsApprovalGate: false,
      enablesDeslopByDefault: false,
    });
    expect(body.templates[1]?.requiresBlueprint).toBe(true);
    expect(body.templates[2]?.supportsApprovalGate).toBe(true);
    expect(body.templates[3]?.enablesDeslopByDefault).toBe(true);
    expect(body.templates[4]).toMatchObject({
      name: '深度四阶质检流',
      requiresBlueprint: false,
      supportsApprovalGate: false,
      defaultMode: 'full_pipeline',
    });
  });

  it('requiredWorkflowRolesForTemplate：deep_audit 即使关闭摘要也要求 lorekeeper（outline_only 除外）', () => {
    // 关闭 critic / summary 的 deep_audit 成文模式仍必须包含 lorekeeper（reconciling 账本校准）
    expect(
      requiredWorkflowRolesForTemplate('deep_audit', 'full_pipeline', {
        enableCritic: false,
        enableSummary: false,
      }),
    ).toEqual(['showrunner', 'writer', 'lorekeeper']);
    expect(
      requiredWorkflowRolesForTemplate('deep_audit', 'write_chapters', {
        enableCritic: false,
        enableSummary: false,
      }),
    ).toEqual(['writer', 'lorekeeper']);
    // outline_only 不执行成文与记忆校准，无需 lorekeeper
    expect(
      requiredWorkflowRolesForTemplate('deep_audit', 'outline_only', {
        enableCritic: true,
        enableSummary: true,
      }),
    ).toEqual(['showrunner']);
    // 其它模板行为与 Change 4–7 完全一致
    expect(
      requiredWorkflowRolesForTemplate('standard', 'full_pipeline', {
        enableCritic: false,
        enableSummary: false,
      }),
    ).toEqual(['showrunner', 'writer']);
  });

  it('POST /workflows/runs：deep_audit 默认开启 critic 与 summary，并需要 lorekeeper 绑定', async () => {
    context = await createTestServer();
    const seeded = await seedProviderAndModel(context);
    for (const role of ['showrunner', 'writer', 'critic'] as const) {
      await bindRole(context, role, seeded.modelId);
    }
    const book = await createBook(context.app, { title: '深度质检默认值' });

    // 缺 lorekeeper → 409（即使显式关闭 enableSummary，deep_audit 仍需 lorekeeper 校准账本）
    const blocked = await postRun(context, {
      bookId: book.id,
      mode: 'full_pipeline',
      template: 'deep_audit',
      enableSummary: false,
      autoCreateChapters: { count: 1 },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<ApiError>().code).toBe('AGENT_ROLE_UNBOUND');

    await bindRole(context, 'lorekeeper', seeded.modelId);

    const created = await postRun(context, {
      bookId: book.id,
      mode: 'full_pipeline',
      template: 'deep_audit',
      autoCreateChapters: { count: 1 },
    });
    expect(created.statusCode).toBe(201);
    const detail = created.json<WorkflowRunDetailDto>();
    expect(detail.template).toBe('deep_audit');
    // 未显式传 false 时默认保持开启，保证四阶闭环完整
    expect(detail.config.enableCritic).toBe(true);
    expect(detail.config.enableSummary).toBe(true);
  });

  /* --------------------- deconstruct_imitate 蓝图校验 --------------------- */
  it('deconstruct_imitate 无蓝图时 409 REFERENCE_BLUEPRINT_REQUIRED 且不残留章节 / 批次', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const book = await createBook(context.app, { title: '拆书缺蓝图' });

    const response = await postRun(context, {
      bookId: book.id,
      mode: 'full_pipeline',
      template: 'deconstruct_imitate',
      autoCreateChapters: { count: 2 },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('REFERENCE_BLUEPRINT_REQUIRED');
    // 前置校验发生在建章与写库之前：零孤立章节、零孤立批次、零入队
    expect(context.store.state.chapters.size).toBe(0);
    expect(context.store.state.workflowRuns.size).toBe(0);
    expect(context.workflowQueue.enqueued).toHaveLength(0);
  });

  it('deconstruct_imitate 自动继承书籍绑定蓝图并写入配置快照', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '拆书继承');
    const blueprintId = await seedReferenceBlueprint(context, { platformFlavor: 'qidian' });
    await context.store.referenceLibrary.upsertBinding(bookId, blueprintId);

    const response = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'deconstruct_imitate',
      chapterIds,
      segmentCount: 4,
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.template).toBe('deconstruct_imitate');
    expect(body.blueprintApproved).toBe(false);
    expect(body.approvedAt).toBeNull();
    expect(body.config.referenceBlueprintId).toBe(blueprintId);
    expect(body.config.segmentCount).toBe(4);
    expect(body.config.enableDeslop).toBe(false);
  });

  it('deconstruct_imitate 显式蓝图不存在时 404 REFERENCE_BLUEPRINT_NOT_FOUND', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '拆书显式蓝图');

    const missing = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'deconstruct_imitate',
      chapterIds,
      referenceBlueprintId: UNKNOWN_ID,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ApiError>().code).toBe('REFERENCE_BLUEPRINT_NOT_FOUND');

    const blueprintId = await seedReferenceBlueprint(context);
    const ok = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'deconstruct_imitate',
      chapterIds,
      referenceBlueprintId: blueprintId,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json<WorkflowRunDetailDto>().config.referenceBlueprintId).toBe(blueprintId);
  });

  /* --------------------------- viral_deslop 归一 --------------------------- */
  it('viral_deslop 默认开启去 AI 味精修，平台风味回退绑定蓝图或番茄', async () => {
    context = await createTestServer();
    await bindAllRoles(context);

    const plain = await seedBookChapters(context, '去味默认');
    const defaulted = await postRun(context, {
      bookId: plain.bookId,
      mode: 'full_pipeline',
      template: 'viral_deslop',
      chapterIds: plain.chapterIds,
    });
    expect(defaulted.statusCode).toBe(201);
    const defaultBody = defaulted.json<WorkflowRunDetailDto>();
    expect(defaultBody.template).toBe('viral_deslop');
    expect(defaultBody.config.enableDeslop).toBe(true);
    expect(defaultBody.config.platformFlavor).toBe('fanqie');

    const disabled = await seedBookChapters(context, '去味关闭');
    const disabledResponse = await postRun(context, {
      bookId: disabled.bookId,
      mode: 'full_pipeline',
      template: 'viral_deslop',
      chapterIds: disabled.chapterIds,
      enableDeslop: false,
    });
    expect(disabledResponse.statusCode).toBe(201);
    expect(disabledResponse.json<WorkflowRunDetailDto>().config.enableDeslop).toBe(false);

    const boundBook = await seedBookChapters(context, '去味绑定');
    const blueprintId = await seedReferenceBlueprint(context, { platformFlavor: 'jjwxc' });
    await context.store.referenceLibrary.upsertBinding(boundBook.bookId, blueprintId);
    const bound = await postRun(context, {
      bookId: boundBook.bookId,
      mode: 'full_pipeline',
      template: 'viral_deslop',
      chapterIds: boundBook.chapterIds,
    });
    expect(bound.statusCode).toBe(201);
    expect(bound.json<WorkflowRunDetailDto>().config.platformFlavor).toBe('jjwxc');
  });

  /* ------------------------- 在线保存章节蓝图 ------------------------- */
  it('awaiting_approval 可保存章节蓝图，非审核态返回 409', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '蓝图编辑');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
    });
    expect(created.statusCode).toBe(201);
    const run = created.json<WorkflowRunDetailDto>();
    const firstStepId = run.steps[0]!.id;

    patchRun(context, run.id, { status: 'awaiting_approval' });
    patchStep(context, run.id, firstStepId, {
      stage: 'blueprint_ready',
      blueprint: makeChapterBlueprint(),
    });

    const edited = makeChapterBlueprint({
      turningPoint: '主角当众撕毁退婚书',
      endingHook: '长老背后浮现更高层的势力徽记',
    });
    const response = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/workflows/runs/${run.id}/steps/${firstStepId}/blueprint`,
      payload: { blueprint: edited },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowStepDto>();
    expect(body.id).toBe(firstStepId);
    expect(body.blueprint).toEqual(edited);

    const stored = readRun(context, run.id).steps.find((step) => step.id === firstStepId);
    expect(stored?.blueprint?.turningPoint).toBe('主角当众撕毁退婚书');

    // 非待审核 / 已暂停态：409
    patchRun(context, run.id, { status: 'running' });
    const rejected = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/workflows/runs/${run.id}/steps/${firstStepId}/blueprint`,
      payload: { blueprint: edited },
    });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');
  });

  it('保存蓝图：批次 / 步骤不存在分别返回 404', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '蓝图 404');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
    });
    const run = created.json<WorkflowRunDetailDto>();
    patchRun(context, run.id, { status: 'awaiting_approval' });

    const missingStep = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/workflows/runs/${run.id}/steps/${UNKNOWN_ID}/blueprint`,
      payload: { blueprint: makeChapterBlueprint() },
    });
    expect(missingStep.statusCode).toBe(404);
    expect(missingStep.json<ApiError>().code).toBe('WORKFLOW_STEP_NOT_FOUND');

    const missingRun = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/workflows/runs/${UNKNOWN_ID}/steps/${run.steps[0]!.id}/blueprint`,
      payload: { blueprint: makeChapterBlueprint() },
    });
    expect(missingRun.statusCode).toBe(404);
    expect(missingRun.json<ApiError>().code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });

  /* --------------------------- 批准蓝图并放行 --------------------------- */
  it('approve：置 blueprintApproved / approvedAt、保留蓝图并重新入队广播', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '审核放行');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
      maxCostUsd: 5,
    });
    const run = created.json<WorkflowRunDetailDto>();
    const approvedBlueprint = makeChapterBlueprint({ chapterGoal: '作者已确认的目标' });

    patchRun(context, run.id, { status: 'awaiting_approval', spentCostUsd: 0.5 });
    for (const step of run.steps) {
      patchStep(context, run.id, step.id, {
        stage: 'blueprint_ready',
        blueprint: approvedBlueprint,
      });
    }
    const enqueuedBefore = context.workflowQueue.enqueued.length;

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/approve`,
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('queued');
    expect(body.blueprintApproved).toBe(true);
    expect(body.approvedAt).not.toBeNull();
    expect(body.pauseRequested).toBe(false);
    expect(body.pauseReason).toBeNull();
    // 蓝图保留、阶段复位为 idle，供 Worker Phase B 直接按确认蓝图成文
    expect(body.steps.every((step) => step.status === 'pending')).toBe(true);
    expect(body.steps.every((step) => step.stage === 'idle')).toBe(true);
    expect(body.steps.every((step) => step.blueprint?.chapterGoal === '作者已确认的目标')).toBe(
      true,
    );

    expect(context.workflowQueue.enqueued).toHaveLength(enqueuedBefore + 1);
    expect(context.workflowQueue.enqueued.at(-1)).toBe(run.id);
    expect(context.workflowEventBus.published.at(-1)).toMatchObject({
      type: 'workflow.queued',
      runId: run.id,
      status: 'queued',
    });
  });

  it('approve：非待审核态 409，超预算 402，上调预算后放行', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '审核预算');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
      maxCostUsd: 2,
    });
    const run = created.json<WorkflowRunDetailDto>();

    // 非待审核态
    patchRun(context, run.id, { status: 'running' });
    const wrongState = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/approve`,
      payload: {},
    });
    expect(wrongState.statusCode).toBe(409);
    expect(wrongState.json<ApiError>().code).toBe('WORKFLOW_INVALID_STATE');

    // 已耗尽预算
    patchRun(context, run.id, { status: 'awaiting_approval', spentCostUsd: 2 });
    const overBudget = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/approve`,
      payload: {},
    });
    expect(overBudget.statusCode).toBe(402);
    expect(overBudget.json<ApiError>().code).toBe('BUDGET_EXCEEDED');

    const raised = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/approve`,
      payload: { maxCostUsd: 4 },
    });
    expect(raised.statusCode).toBe(200);
    const raisedBody = raised.json<WorkflowRunDetailDto>();
    expect(raisedBody.status).toBe('queued');
    expect(raisedBody.maxCostUsd).toBe(4);
    expect(raisedBody.blueprintApproved).toBe(true);
  });

  it('approve：成文角色被解绑后 409 拒绝放行', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '审核角色缺失');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
    });
    const run = created.json<WorkflowRunDetailDto>();
    patchRun(context, run.id, { status: 'awaiting_approval' });
    context.store.state.roles.delete('writer');

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/approve`,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('AGENT_ROLE_UNBOUND');
  });

  /* --------------------- 活跃态删除保护与取消放行 --------------------- */
  it('DELETE 拦截 awaiting_approval 批次返回 409 WORKFLOW_RUN_ACTIVE', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '审核删除保护');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
    });
    const run = created.json<WorkflowRunDetailDto>();
    patchRun(context, run.id, { status: 'awaiting_approval' });

    const response = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/workflows/runs/${run.id}`,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<ApiError>().code).toBe('WORKFLOW_RUN_ACTIVE');
  });

  it('cancel：awaiting_approval 批次立即收敛 cancelled 且步骤置 skipped', async () => {
    context = await createTestServer();
    await bindAllRoles(context);
    const { bookId, chapterIds } = await seedBookChapters(context, '审核取消');
    const created = await postRun(context, {
      bookId,
      mode: 'full_pipeline',
      template: 'blueprint_hitl',
      chapterIds,
    });
    const run = created.json<WorkflowRunDetailDto>();
    patchRun(context, run.id, { status: 'awaiting_approval' });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/workflows/runs/${run.id}/cancel`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WorkflowRunDetailDto>();
    expect(body.status).toBe('cancelled');
    expect(body.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(context.workflowEventBus.published.at(-1)).toMatchObject({
      type: 'workflow.cancelled',
      runId: run.id,
    });
  });

  /* ---------------------------- 模板筛选 ---------------------------- */
  it('列表支持 ?template= 筛选并透传模板字段', async () => {
    context = await createTestServer();
    await bindAllRoles(context);

    const standard = await seedBookChapters(context, '标准流');
    await postRun(context, {
      bookId: standard.bookId,
      mode: 'full_pipeline',
      chapterIds: standard.chapterIds,
    });

    const viral = await seedBookChapters(context, '去味流');
    await postRun(context, {
      bookId: viral.bookId,
      mode: 'full_pipeline',
      template: 'viral_deslop',
      chapterIds: viral.chapterIds,
    });

    const filtered = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/runs?template=viral_deslop',
    });
    expect(filtered.statusCode).toBe(200);
    const body = filtered.json<WorkflowRunListResponse>();
    expect(body.total).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.template).toBe('viral_deslop');
    expect(body.items[0]?.bookTitle).toBe('去味流');
  });
});

describe('GET /api/v1/workflows/events (SSE)', () => {
  let context: TestServerContext | null = null;
  let abortController: AbortController | null = null;

  afterEach(async () => {
    abortController?.abort();
    await context?.app.close();
    context = null;
    abortController = null;
  });

  function makeEvent(overrides: Partial<WorkflowEvent> & { runId: string }): WorkflowEvent {
    return workflowEventSchema.parse({
      type: 'workflow.step_updated',
      bookId: UNKNOWN_ID,
      status: 'running',
      timestamp: new Date('2025-01-01T00:00:05.000Z').toISOString(),
      totalSteps: 2,
      completedSteps: 1,
      failedSteps: 0,
      spentCostUsd: 0.12,
      maxCostUsd: 5,
      ...overrides,
    });
  }

  it('握手 ready 帧 → 按 runId 过滤转发 → 心跳 → 断开退订', async () => {
    context = await createTestServer({ sseHeartbeatMs: 40 });
    const baseUrl = await context.app.listen({ host: '127.0.0.1', port: 0 });
    const targetRunId = '22222222-2222-4222-8222-222222222222';
    const otherRunId = '33333333-3333-4333-8333-333333333333';

    abortController = new AbortController();
    const response = await fetch(
      `${baseUrl}/api/v1/workflows/events?runId=${targetRunId}`,
      { headers: { accept: 'text/event-stream' }, signal: abortController.signal },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(response.body).not.toBeNull();

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readChunk = async (marker: string): Promise<{ done: boolean; value?: Uint8Array }> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`SSE 读取超时（等待 ${marker}）`)), 2_000);
      });
      try {
        return await Promise.race([reader.read(), timeout]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    };

    const readUntil = async (marker: string): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (!buffer.includes(marker)) {
        if (Date.now() > deadline) {
          throw new Error(`等待 SSE 片段超时：${marker}；当前缓冲：${buffer}`);
        }
        const chunk = await readChunk(marker);
        if (chunk.done) {
          throw new Error(`SSE 连接提前结束（等待 ${marker}）`);
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    };

    await readUntil(`event: ${WORKFLOW_SSE_EVENT_NAMES.ready}`);
    await readUntil('fanxiaoshuo:events:workflows');
    await readUntil(targetRunId);

    context.workflowEventBus.emit(makeEvent({ runId: otherRunId, spentCostUsd: 9.99 }));
    context.workflowEventBus.emit(
      makeEvent({
        runId: targetRunId,
        stepId: '44444444-4444-4444-8444-444444444444',
        chapterId: UNKNOWN_ID,
        stepIndex: 1,
        stepStatus: 'running',
        stepStage: 'reviewing',
        criticScore: 82,
      }),
    );

    await readUntil(`event: ${WORKFLOW_SSE_EVENT_NAMES.workflowEvent}`);
    await readUntil('"stepStage":"reviewing"');
    await readUntil('"criticScore":82');
    // 非目标批次的事件必须被过滤掉
    expect(buffer).not.toContain(otherRunId);

    await readUntil(`event: ${WORKFLOW_SSE_EVENT_NAMES.ping}`);
    expect(context.workflowEventBus.handlers.size).toBe(1);

    await reader.cancel().catch(() => undefined);
    abortController.abort();
    const releaseDeadline = Date.now() + 3_000;
    while (context.workflowEventBus.handlers.size > 0 && Date.now() < releaseDeadline) {
      await delay(25);
    }

    expect(context.workflowEventBus.handlers.size).toBe(0);
    expect(context.workflowEventBus.unsubscribeCount).toBeGreaterThanOrEqual(1);
  });

  it('非法 runId 查询参数返回 400', async () => {
    context = await createTestServer();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/workflows/events?runId=not-a-uuid',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ApiError>().code).toBe('VALIDATION_ERROR');
  });
});
