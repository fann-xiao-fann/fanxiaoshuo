import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type {
  AgentRole,
  ChapterBlueprint,
  WorkflowRunConfig,
  WorkflowStepStage,
} from '@fanxiaoshuo/shared';
import {
  BATCH_CHAPTER_WORKFLOW_ID,
  BudgetExceededError,
  ModelGateway,
  createFanXiaoshuoRuntime,
  type BatchChapterWorkflowHooks,
  type BatchChapterWorkflowInput,
  type BatchChapterWorkflowStageMeta,
  type ContextReferenceBlueprintInput,
  type ResolvedModelConfig,
  type UsageLogRecordInput,
  type WorkflowRoleModelInput,
} from '../index.js';

/* -------------------------------------------------------------------------- */
/*                                   测试基线                                  */
/* -------------------------------------------------------------------------- */

const BASE_CONFIG: ResolvedModelConfig = {
  providerId: '33333333-3333-4333-8333-333333333333',
  providerName: 'mock-provider',
  protocol: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-batch-chapter-secret-abcdef',
  modelId: 'mock-model',
  displayName: 'Mock Model',
  inputPricePer1m: 0.15,
  outputPricePer1m: 0.6,
};

/** 单次 Mock 调用的 Token 用量（1000 in / 500 out → $0.00045）。 */
const CALL_INPUT_TOKENS = 1000;
const CALL_OUTPUT_TOKENS = 500;
const CALL_COST_USD = 0.00045;

const WORKFLOW_CONFIG: WorkflowRunConfig = {
  enableCritic: true,
  minPassScore: 75,
  maxReworkRounds: 2,
  enableSummary: true,
  maxContextTokens: 4_000,
  instruction: '',
  template: 'standard',
  referenceBlueprintId: null,
  platformFlavor: null,
  enableDeslop: false,
  segmentCount: 3,
};

const ROLE_MODEL: WorkflowRoleModelInput = {
  config: BASE_CONFIG,
  temperature: 0.7,
  maxOutputTokens: 4_096,
};

/** 作品绑定的参考拆书蓝图（用于验证批量流水线的蓝图感知）。 */
const REFERENCE_BLUEPRINT: ContextReferenceBlueprintInput = {
  title: '星海旧梦',
  platformFlavor: 'fanqie',
  genre: '都市异能',
  summary: '三章内完成两次小兑现。',
  blueprint: {
    goldenThreeChapters: {
      openingHook: '开篇以失败的降落把主角推入绝境。',
      chapter1Goal: '交代处境与旧案线索。',
      chapter2Goal: '阻力升级并首次小兑现。',
      chapter3Goal: '完成闭环并抬高悬念。',
      pacingCurve: '钩子 → 加压 → 兑现 → 再钩子。',
    },
    styleDna: {
      pov: '第三人称限知视角。',
      sentenceRhythm: '短句推进，长句收束。',
      dialogueRatio: '对话约占 40%。',
      emotionalTone: '克制中带压迫感。',
      signatureTechniques: ['动作替代情绪'],
      forbiddenCliches: ['禁止「嘴角勾起一抹弧度」式笑容'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级。',
      hookDensity: '每章 2–3 个钩子。',
      payoffStyle: '小爽点每章兑现一次。',
      cliffhangerFormula: '进展出现时引入新事实，制造两难。',
    },
    characterArchetypes: [],
    promptDirective: '开篇 300 字内进入强冲突，章末用未完成动作收束。',
  },
};

const FIRST_REVIEW_JSON = JSON.stringify({
  score: 60,
  passed: false,
  summary: '开场铺垫过长，人物口吻漂移',
  issues: ['前两段铺垫过长', '沈青梧说话太跳脱'],
  reworkGuidance: '压缩开场并把两处台词改成克制语气',
});

const SECOND_REVIEW_JSON = JSON.stringify({
  score: 88,
  passed: true,
  summary: '修改到位，钩子有效',
  issues: [],
  reworkGuidance: '',
});

const SUMMARY_JSON = JSON.stringify({
  summary: '沈青梧上山问剑，败于内门师兄之手，却悟出断剑第二式。',
  keyEvents: ['上山问剑', '败于内门师兄', '悟出断剑第二式'],
  charactersPresent: ['沈青梧'],
});

const OUTLINE_JSON = JSON.stringify({
  outline:
    '核心目标：沈青梧上山问剑并遭遇第一次败北\n主要冲突：内门师兄以境界压人\n推进节拍：上山 → 交锋 → 败北 → 悟招\n章末钩子：断剑在夜里自行鸣响',
});

/** `blueprint_hitl` / `deconstruct_imitate` 的结构化蓝图输出（3 拍）。 */
const BLUEPRINT_JSON = JSON.stringify({
  chapterGoal: '在本章结束前迫使沈青梧当众接下生死状',
  sceneBeats: [
    '起势：沈青梧在演武台被内门师兄逼迫签下生死状。',
    '升级：对方以境界压人，沈青梧当众受辱，左肩骨裂。',
    '留钩：断剑在夜里自行鸣响，剑身浮出第二个名字。',
  ],
  coreConflict: '沈青梧与内门师兄的实力与辈分差距',
  turningPoint: '长老当众读出断剑的旧案记录',
  foreshadowingHooks: ['埋设：断剑上的缺口', '回收：旧案卷宗的签名'],
  characterStates: ['沈青梧：左肩骨裂，心境转冷'],
  endingHook: '断剑在夜里自行鸣响，剑身浮出第二个名字',
});

/** 作者在线编辑后的蓝图（用于验证 Phase B 严格按确认蓝图成文）。 */
const EDITED_BLUEPRINT: ChapterBlueprint = {
  chapterGoal: '本章必须让沈青梧失去山门庇护',
  sceneBeats: [
    '起势：作者改写——长老当众撕掉生死状。',
    '升级：内门师兄转而指控沈青梧偷学禁术。',
    '留钩：作者改写钩子——断剑浮出第二个名字。',
  ],
  coreConflict: '山门高层需要一个替罪之人',
  turningPoint: '作者改写转折——长老当众撕掉生死状',
  foreshadowingHooks: ['埋设：禁术拓本的墨迹'],
  characterStates: ['沈青梧：被逐出内门，心境转冷'],
  endingHook: '作者改写钩子——断剑浮出第二个名字',
};

/** 按调用顺序返回预设文本的 Mock 模型。 */
function createScriptedModel(texts: readonly string[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    provider: 'mock-provider',
    modelId: 'mock-model',
    doGenerate: async () => {
      const text = texts[Math.min(index, texts.length - 1)] ?? '';
      index += 1;
      return {
        content: [{ type: 'text' as const, text }],
        finishReason: { unified: 'stop', raw: 'stop' } as const,
        usage: {
          inputTokens: {
            total: CALL_INPUT_TOKENS,
            noCache: CALL_INPUT_TOKENS,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: { total: CALL_OUTPUT_TOKENS, text: CALL_OUTPUT_TOKENS, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}

interface MockModels {
  readonly showrunner?: MockLanguageModelV4;
  readonly writer?: MockLanguageModelV4;
  readonly critic?: MockLanguageModelV4;
  readonly lorekeeper?: MockLanguageModelV4;
}

interface Harness {
  readonly runtime: ReturnType<typeof createFanXiaoshuoRuntime>;
  readonly records: UsageLogRecordInput[];
}

function createHarness(): Harness {
  const records: UsageLogRecordInput[] = [];

  const gateway = new ModelGateway({
    usageLogger: (record) => {
      records.push(record);
    },
    createLanguageModel: () => {
      throw new Error('测试不应直接构造上游模型：请通过 languageModelOverrides 注入 Mock 模型');
    },
  });

  // 用钩子统一注入 Mock 模型，避免每个用例重复拼装。
  const runtime = createFanXiaoshuoRuntime({ gateway });
  return { runtime, records };
}

function withOverrides(
  hooks: BatchChapterWorkflowHooks,
  models: MockModels,
): BatchChapterWorkflowHooks {
  const overrides: Partial<Record<AgentRole, MockLanguageModelV4>> = {};
  for (const [role, model] of Object.entries(models)) {
    if (model) overrides[role as AgentRole] = model;
  }
  return { ...hooks, languageModelOverrides: overrides };
}

function buildInput(
  mode: BatchChapterWorkflowInput['mode'],
  overrides: Partial<BatchChapterWorkflowInput> = {},
): BatchChapterWorkflowInput {
  return {
    runId: '11111111-1111-4111-8111-111111111111',
    mode,
    book: { title: '断剑问天', genre: '东方玄幻', targetChapterWords: 2_000 },
    bookOutline: {
      mainPlot: '少年持断剑北上问道',
      worldSetting: '九州灵气衰微',
      styleGuide: '冷峻克制',
      endingPlan: '剑归九州',
    },
    cards: [],
    recentSummaries: [],
    prevChapter: null,
    chapter: {
      id: '22222222-2222-4222-8222-222222222222',
      title: '第二章 问剑',
      contentText: '',
      outline: '旧细纲：上山问剑',
    },
    config: WORKFLOW_CONFIG,
    models: {
      showrunner: ROLE_MODEL,
      writer: ROLE_MODEL,
      critic: ROLE_MODEL,
      lorekeeper: ROLE_MODEL,
    },
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/*                                    用例                                     */
/* -------------------------------------------------------------------------- */

describe(`Mastra 单章批量工作流（${BATCH_CHAPTER_WORKFLOW_ID}）`, () => {
  it('outline_only 仅执行 showrunner 拆细纲，不写作、不审稿、不提炼摘要', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('outline_only'),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner },
      ),
    );

    expect(result.workflowId).toBe(BATCH_CHAPTER_WORKFLOW_ID);
    expect(result.mastraRunId.length).toBeGreaterThan(0);
    expect(result.stoppedReason).toBeNull();
    expect(result.plannedOutline).toContain('核心目标：沈青梧上山问剑');
    expect(result.contentText).toBeNull();
    expect(result.outputWordCount).toBe(0);
    expect(result.reworkCount).toBe(0);
    expect(result.criticReview).toBeNull();
    expect(result.extractedSummary).toBeNull();
    expect(result.inputTokens).toBe(CALL_INPUT_TOKENS);
    expect(result.outputTokens).toBe(CALL_OUTPUT_TOKENS);
    expect(result.estimatedCostUsd).toBeCloseTo(CALL_COST_USD, 8);

    expect(stages).toEqual(['planning', 'done']);
    expect(showrunner.doGenerateCalls).toHaveLength(1);
    expect(records.map((record) => record.scene)).toEqual(['outline-plan']);
    expect(records[0]?.role).toBe('showrunner');
  });

  it('full_pipeline 串起细纲→成文→审稿不通过→返工 1 轮→复审通过→摘要提炼', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel([
      '初稿：沈青梧提剑上山，山风灌满衣袖。',
      '修订稿：沈青梧提剑上山，只说了三个字——「我来问剑。」',
    ]);
    const critic = createScriptedModel([FIRST_REVIEW_JSON, SECOND_REVIEW_JSON]);
    const lorekeeper = createScriptedModel([SUMMARY_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const stageMetas: (BatchChapterWorkflowStageMeta | undefined)[] = [];

    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline'),
      withOverrides(
        {
          onStageChange: (stage, meta) => {
            stages.push(stage);
            stageMetas.push(meta);
          },
        },
        { showrunner, writer, critic, lorekeeper },
      ),
    );

    // 阶段顺序完整覆盖规划 / 成文 / 审稿 / 返工 / 复审 / 摘要 / 完成
    expect(stages).toEqual([
      'planning',
      'writing',
      'reviewing',
      'reworking',
      'reviewing',
      'summarizing',
      'done',
    ]);
    const reworkMetaIndex = stages.indexOf('reworking');
    expect(stageMetas[reworkMetaIndex]).toEqual({ reworkCount: 1, criticScore: 60 });

    expect(result.stoppedReason).toBeNull();
    expect(result.reworkCount).toBe(1);
    expect(result.criticReview).toEqual({
      score: 88,
      passed: true,
      summary: '修改到位，钩子有效',
      issues: [],
      reworkGuidance: '',
    });
    expect(result.contentText).toContain('我来问剑');
    expect(result.outputWordCount).toBeGreaterThan(0);
    expect(result.extractedSummary).toEqual({
      summary: '沈青梧上山问剑，败于内门师兄之手，却悟出断剑第二式。',
      keyEvents: ['上山问剑', '败于内门师兄', '悟出断剑第二式'],
      charactersPresent: ['沈青梧'],
    });
    expect(result.plannedOutline).toContain('章末钩子：断剑在夜里自行鸣响');

    // Token 与费用精确累加：共 6 次调用（细纲 1 + 初稿 1 + 审稿 2 + 返工 1 + 摘要 1）
    expect(showrunner.doGenerateCalls).toHaveLength(1);
    expect(writer.doGenerateCalls).toHaveLength(2);
    expect(critic.doGenerateCalls).toHaveLength(2);
    expect(lorekeeper.doGenerateCalls).toHaveLength(1);
    expect(result.inputTokens).toBe(CALL_INPUT_TOKENS * 6);
    expect(result.outputTokens).toBe(CALL_OUTPUT_TOKENS * 6);
    expect(result.estimatedCostUsd).toBeCloseTo(CALL_COST_USD * 6, 8);

    expect(records.map((record) => record.scene)).toEqual([
      'outline-plan',
      'chapter-write',
      'chapter-review',
      'chapter-write',
      'chapter-review',
      'lore-extract',
    ]);
    expect(records.map((record) => record.role)).toEqual([
      'showrunner',
      'writer',
      'critic',
      'writer',
      'critic',
      'lorekeeper',
    ]);
  });

  it('累计费用触及 maxCostUsd 时抛出 BudgetExceededError（不被包成 INTERNAL_ERROR）', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel(['初稿正文']);
    const { runtime } = createHarness();

    const input = buildInput('full_pipeline', {
      budget: { maxCostUsd: 0.0001, spentCostUsd: 0 },
    });

    let caught: unknown;
    try {
      await runtime.runBatchChapterWorkflow(
        input,
        withOverrides({}, { showrunner, writer }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BudgetExceededError);
    const budgetError = caught as BudgetExceededError;
    expect(budgetError.code).toBe('BUDGET_EXCEEDED');
    expect(budgetError.runId).toBe(input.runId);
    expect(budgetError.maxCostUsd).toBe(0.0001);
    expect(budgetError.spentCostUsd).toBeCloseTo(CALL_COST_USD, 8);
    // 第一次细纲调用成功，第二次（写作）调用前被熔断，绝不产生第三次调用。
    expect(showrunner.doGenerateCalls).toHaveLength(1);
    expect(writer.doGenerateCalls).toHaveLength(0);
  });

  it('shouldStop 返回 pause 时安全提前返回 paused，不发起任何模型调用', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline'),
      withOverrides(
        {
          shouldStop: () => 'pause',
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner },
      ),
    );

    expect(result.stoppedReason).toBe('paused');
    expect(result.contentText).toBeNull();
    expect(result.plannedOutline).toBeNull();
    expect(result.reworkCount).toBe(0);
    expect(result.criticReview).toBeNull();
    expect(result.extractedSummary).toBeNull();
    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.estimatedCostUsd).toBe(0);

    expect(stages).toEqual([]);
    expect(showrunner.doGenerateCalls).toHaveLength(0);
    expect(records).toHaveLength(0);
  });

  it('绑定参考拆书蓝图后 showrunner 拆细纲与 writer 成文均注入同一套蓝图规则', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel(['修订后的正文：沈青梧提剑上山。']);
    const { runtime, records } = createHarness();

    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        referenceBlueprint: REFERENCE_BLUEPRINT,
        config: { ...WORKFLOW_CONFIG, enableCritic: false, enableSummary: false },
      }),
      withOverrides({}, { showrunner, writer }),
    );

    expect(result.stoppedReason).toBeNull();
    expect(result.plannedOutline).toContain('核心目标');
    expect(records.map((record) => record.scene)).toEqual(['outline-plan', 'chapter-write']);

    const outlinePrompt = JSON.stringify(showrunner.doGenerateCalls[0]?.prompt ?? []);
    expect(outlinePrompt).toContain('参考拆书蓝图');
    expect(outlinePrompt).toContain('番茄风味');
    expect(outlinePrompt).toContain('严禁照搬原著人名');
    expect(outlinePrompt).toContain('轻视 → 压制 → 反打 → 升级');

    const writerPrompt = JSON.stringify(writer.doGenerateCalls[0]?.prompt ?? []);
    expect(writerPrompt).toContain('参考拆书蓝图');
    expect(writerPrompt).toContain('禁用套话');
    expect(writerPrompt).toContain('开篇 300 字内进入强冲突');
  });
});


/* -------------------------------------------------------------------------- */
/*              多模板编排：blueprint_hitl / deconstruct_imitate / viral_deslop */
/* -------------------------------------------------------------------------- */

describe('Mastra 单章批量工作流 · 多模板编排', () => {
  it('blueprint_hitl Phase A（blueprint_only）只调 showrunner，产出蓝图并停在 blueprint_ready', async () => {
    const showrunner = createScriptedModel([BLUEPRINT_JSON]);
    const writer = createScriptedModel(['不应被调用']);
    const lorekeeper = createScriptedModel([SUMMARY_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        phase: 'blueprint_only',
        config: { ...WORKFLOW_CONFIG, template: 'blueprint_hitl' },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer, lorekeeper },
      ),
    );

    // 只经历规划 → 蓝图待审核，绝不进入成文 / 审稿 / 摘要 / 完成
    expect(stages).toEqual(['planning', 'blueprint_ready']);

    expect(result.stoppedReason).toBeNull();
    expect(result.plannedBlueprint).not.toBeNull();
    expect(result.plannedBlueprint?.sceneBeats).toHaveLength(3);
    expect(result.plannedBlueprint?.turningPoint).toBe('长老当众读出断剑的旧案记录');
    expect(result.plannedOutline).toContain('核心目标：在本章结束前迫使沈青梧当众接下生死状');
    expect(result.plannedOutline).toContain('章末钩子：断剑在夜里自行鸣响');
    expect(result.contentText).toBeNull();
    expect(result.outputWordCount).toBe(0);
    expect(result.criticReview).toBeNull();
    expect(result.extractedSummary).toBeNull();
    expect(result.deslopReport).toBeNull();

    expect(showrunner.doGenerateCalls).toHaveLength(1);
    expect(writer.doGenerateCalls).toHaveLength(0);
    expect(lorekeeper.doGenerateCalls).toHaveLength(0);
    expect(records.map((record) => record.scene)).toEqual(['outline-plan']);

    // 提示词要求精确 3 拍并声明结构化字段契约
    const showrunnerPrompt = JSON.stringify(showrunner.doGenerateCalls[0]?.prompt ?? []);
    expect(showrunnerPrompt).toContain('3 条叙事节拍');
    expect(showrunnerPrompt).toContain('sceneBeats');
  });

  it('blueprint_hitl Phase B（draft_from_blueprint）跳过 showrunner，严格按作者修改后的蓝图成文', async () => {
    const showrunner = createScriptedModel(['不应被调用']);
    const writer = createScriptedModel(['长老把生死状撕成两半，纸屑落在沈青梧脚边。']);
    const critic = createScriptedModel([SECOND_REVIEW_JSON]);
    const lorekeeper = createScriptedModel([SUMMARY_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        phase: 'draft_from_blueprint',
        approvedBlueprint: EDITED_BLUEPRINT,
        config: { ...WORKFLOW_CONFIG, template: 'blueprint_hitl', maxReworkRounds: 0 },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer, critic, lorekeeper },
      ),
    );

    // 跳过重规划：直接从成文开始
    expect(stages).toEqual(['writing', 'reviewing', 'summarizing', 'done']);
    expect(showrunner.doGenerateCalls).toHaveLength(0);

    expect(result.plannedBlueprint).toEqual(EDITED_BLUEPRINT);
    expect(result.plannedOutline).toContain('作者改写转折——长老当众撕掉生死状');
    expect(result.plannedOutline).toContain('作者改写钩子——断剑浮出第二个名字');
    expect(result.contentText).toContain('纸屑落在沈青梧脚边');
    expect(result.deslopReport).toBeNull();

    // writer 收到的细纲即作者确认后的蓝图
    const writerPrompt = JSON.stringify(writer.doGenerateCalls[0]?.prompt ?? []);
    expect(writerPrompt).toContain('作者改写转折——长老当众撕掉生死状');
    expect(writerPrompt).toContain('作者改写钩子——断剑浮出第二个名字');
    expect(writerPrompt).toContain('禁术拓本的墨迹');

    expect(records.map((record) => record.scene)).toEqual([
      'chapter-write',
      'chapter-review',
      'lore-extract',
    ]);
  });

  it('deconstruct_imitate 按 3 拍串行起草并在 refining 阶段做衔接精修', async () => {
    const showrunner = createScriptedModel([BLUEPRINT_JSON]);
    const writer = createScriptedModel([
      '第一拍正文。',
      '第二拍正文。',
      '第三拍正文。',
      '精修后的整章正文。',
    ]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          template: 'deconstruct_imitate',
          enableCritic: false,
          enableSummary: false,
          segmentCount: 3,
        },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer },
      ),
    );

    expect(stages).toEqual(['planning', 'segmenting', 'refining', 'done']);
    expect(result.stoppedReason).toBeNull();
    expect(result.plannedBlueprint?.sceneBeats).toHaveLength(3);
    expect(result.contentText).toBe('精修后的整章正文。');

    // 细纲 1 次 + 分拍 3 次 + 精修 1 次
    expect(showrunner.doGenerateCalls).toHaveLength(1);
    expect(writer.doGenerateCalls).toHaveLength(4);
    expect(records.map((record) => record.scene)).toEqual([
      'outline-plan',
      'chapter-write',
      'chapter-write',
      'chapter-write',
      'chapter-write',
    ]);
    expect(records[3]?.role).toBe('writer');

    // 第 2 拍只携带前文尾部与当前拍目标
    const secondBeatPrompt = JSON.stringify(writer.doGenerateCalls[1]?.prompt ?? []);
    expect(secondBeatPrompt).toContain('【本拍任务（第 2 拍）】');
    expect(secondBeatPrompt).toContain('第一拍正文。');
    expect(secondBeatPrompt).not.toContain('第二拍正文。');

    const thirdBeatPrompt = JSON.stringify(writer.doGenerateCalls[2]?.prompt ?? []);
    expect(thirdBeatPrompt).toContain('第二拍正文。');

    // 精修输入为三拍拼接初稿
    const refinePrompt = JSON.stringify(writer.doGenerateCalls[3]?.prompt ?? []);
    expect(refinePrompt).toContain('3 拍初稿的衔接精修');
    expect(refinePrompt).toContain('第一拍正文。');
    expect(refinePrompt).toContain('第三拍正文。');
  });

  it('deconstruct_imitate 第 2 拍起草前触及预算上限时抛出 BudgetExceededError 并中止后续拍', async () => {
    const showrunner = createScriptedModel([BLUEPRINT_JSON]);
    const writer = createScriptedModel(['第一拍正文。', '第二拍正文。', '第三拍正文。']);
    const { runtime } = createHarness();

    const input = buildInput('full_pipeline', {
      config: {
        ...WORKFLOW_CONFIG,
        template: 'deconstruct_imitate',
        enableCritic: false,
        enableSummary: false,
        segmentCount: 3,
      },
      // 一次调用 $0.00045：细纲 + 第 1 拍后已花 $0.0009，第 2 拍前即被熔断
      budget: { maxCostUsd: 0.00089, spentCostUsd: 0 },
    });

    let caught: unknown;
    try {
      await runtime.runBatchChapterWorkflow(input, withOverrides({}, { showrunner, writer }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BudgetExceededError);
    const budgetError = caught as BudgetExceededError;
    expect(budgetError.code).toBe('BUDGET_EXCEEDED');
    expect(budgetError.runId).toBe(input.runId);
    expect(showrunner.doGenerateCalls).toHaveLength(1);
    // 只写完第 1 拍，绝不产生第 2 / 3 拍与精修调用
    expect(writer.doGenerateCalls).toHaveLength(1);
  });

  it('viral_deslop 命中 AI 套话后以 chapter-deslop 场景精修并记录前后对比报告', async () => {
    const dirtyDraft = '他不由得深吸一口气，眼中闪过一丝慌乱，空气仿佛凝固。';
    const cleanDraft = '他攥紧刀柄，掌心全是汗，喉结上下动了一下。';
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel([dirtyDraft, cleanDraft]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          template: 'viral_deslop',
          enableCritic: false,
          enableSummary: false,
        },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer },
      ),
    );

    expect(stages).toEqual(['planning', 'writing', 'deslopping', 'done']);
    expect(result.contentText).toBe(cleanDraft);
    expect(records.map((record) => record.scene)).toEqual([
      'outline-plan',
      'chapter-write',
      'chapter-deslop',
    ]);

    expect(result.deslopReport).not.toBeNull();
    expect(result.deslopReport?.applied).toBe(true);
    expect(result.deslopReport?.beforeClicheCount).toBeGreaterThanOrEqual(4);
    expect(result.deslopReport?.afterClicheCount).toBe(0);
    expect(result.deslopReport?.scoreBefore).toBeLessThan(100);
    expect(result.deslopReport?.scoreAfter).toBe(100);
    expect(result.deslopReport?.matchedCliches).toEqual(
      expect.arrayContaining(['不由得', '深吸一口气', '眼中闪过一丝', '空气仿佛凝固']),
    );

    // 去味提示词精确列出命中词表与平台风味约束
    const deslopPrompt = JSON.stringify(writer.doGenerateCalls[1]?.prompt ?? []);
    expect(deslopPrompt).toContain('「不由得」');
    expect(deslopPrompt).toContain('「眼中闪过一丝」');
    expect(deslopPrompt).toContain('番茄风味');
    expect(deslopPrompt).toContain(dirtyDraft);

    // 规划与成文阶段同样注入平台风味（未配置时回退番茄）
    const planPrompt = JSON.stringify(showrunner.doGenerateCalls[0]?.prompt ?? []);
    expect(planPrompt).toContain('番茄风味');
    const writePrompt = JSON.stringify(writer.doGenerateCalls[0]?.prompt ?? []);
    expect(writePrompt).toContain('番茄风味');
  });

  it('standard + enableDeslop 且正文零命中时只记录 applied=false 报告，不额外调用模型', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel(['沈青梧把刀横在膝上，火折子亮了三次才点着。']);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          enableCritic: false,
          enableSummary: false,
          enableDeslop: true,
        },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer },
      ),
    );

    expect(stages).toEqual(['planning', 'writing', 'done']);
    expect(writer.doGenerateCalls).toHaveLength(1);
    expect(records.map((record) => record.scene)).toEqual(['outline-plan', 'chapter-write']);
    expect(result.deslopReport).toEqual({
      applied: false,
      beforeClicheCount: 0,
      afterClicheCount: 0,
      matchedCliches: [],
      scoreBefore: 100,
      scoreAfter: 100,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*              Change 8：deep_audit 四阶段深度质检流 + 账本自动校准             */
/* -------------------------------------------------------------------------- */

const AUDIT_PASS_JSON = JSON.stringify({
  overallScore: 88,
  passed: true,
  dimensions: {
    consistency: 90,
    pacing: 86,
    characterVoice: 88,
    hookStrength: 92,
    proseQuality: 84,
  },
  summary: '节奏紧凑，钩子有效。',
  issues: ['第3段环境描写略长'],
});

const AUDIT_FAIL_JSON = JSON.stringify({
  overallScore: 62,
  passed: false,
  dimensions: {
    consistency: 70,
    pacing: 52,
    characterVoice: 64,
    hookStrength: 60,
    proseQuality: 66,
  },
  summary: '节奏拖沓，钩子偏弱。',
  issues: ['中段推进过慢'],
});

const LEDGER_JSON = JSON.stringify({
  updates: [
    {
      entryType: 'character_state',
      entityName: '沈青梧',
      status: 'progressed',
      summary: '左肩骨裂仍强撑，心境转冷。',
      evidence: '他按住左肩，指节发白。',
    },
    {
      entryType: 'foreshadowing',
      entityName: '断剑第二式',
      status: 'planted',
      summary: '夜里自行鸣响，剑身浮出第二个名字。',
      evidence: '断剑浮出第二个名字。',
    },
  ],
});

const DEEP_AUDIT_LEDGER_INPUT = [
  {
    id: 'ledger-1',
    entryType: 'foreshadowing' as const,
    entityName: '断剑缺口',
    status: 'planted' as const,
    summary: '剑身缺口来历不明。',
  },
];

describe('deep_audit 四阶段深度质检流（Change 8）', () => {
  it('串起细纲→执笔→编辑精修→五维审校→摘要→账本校准，并产出 auditReport / ledgerUpdates', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const draft = '初稿：沈青梧提剑上山，山风灌满衣袖。';
    const edited = '精修稿：沈青梧提剑上山，衣袖被山风灌得鼓起，只说了三个字——「我来问剑。」';
    const writer = createScriptedModel([draft, edited]);
    const critic = createScriptedModel([AUDIT_PASS_JSON]);
    const lorekeeper = createScriptedModel([SUMMARY_JSON, LEDGER_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          template: 'deep_audit',
          enableCritic: true,
          enableSummary: true,
          maxReworkRounds: 1,
        },
        storyLedger: DEEP_AUDIT_LEDGER_INPUT,
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer, critic, lorekeeper },
      ),
    );

    // 四阶段 + 摘要阶段全部按顺序发出
    expect(stages).toEqual([
      'planning',
      'writing',
      'editing',
      'reviewing',
      'summarizing',
      'reconciling',
      'done',
    ]);

    expect(records.map((record) => record.scene)).toEqual([
      'outline-plan',
      'chapter-write',
      'chapter-edit',
      'chapter-review',
      'lore-extract',
      'memory-reconcile',
    ]);
    expect(records[2]?.role).toBe('writer');
    expect(records[3]?.role).toBe('critic');
    expect(records[5]?.role).toBe('lorekeeper');

    // 精修稿覆盖初稿
    expect(result.contentText).toBe(edited);
    expect(result.reworkCount).toBe(0);

    // 五维报告与既有 critic 字段双写
    expect(result.auditReport).not.toBeNull();
    expect(result.auditReport?.overallScore).toBe(88);
    expect(result.auditReport?.passed).toBe(true);
    expect(result.auditReport?.dimensions).toEqual({
      consistency: 90,
      pacing: 86,
      characterVoice: 88,
      hookStrength: 92,
      proseQuality: 84,
    });
    expect(result.auditReport?.summary).toBe('节奏紧凑，钩子有效。');
    expect(result.auditReport?.issues).toEqual(['第3段环境描写略长']);
    expect(result.auditReport?.ledgerUpdatesCount).toBe(2);

    expect(result.criticReview?.score).toBe(88);
    expect(result.criticReview?.passed).toBe(true);

    // 账本增量产出
    expect(result.ledgerUpdates).toHaveLength(2);
    expect(result.ledgerUpdates[0]).toEqual({
      entryType: 'character_state',
      entityName: '沈青梧',
      status: 'progressed',
      summary: '左肩骨裂仍强撑，心境转冷。',
      evidence: '他按住左肩，指节发白。',
    });

    // 摘要仍可正常解析
    expect(result.extractedSummary?.keyEvents).toEqual([
      '上山问剑',
      '败于内门师兄',
      '悟出断剑第二式',
    ]);

    // 执笔提示词注入了账本上下文
    const writePrompt = JSON.stringify(writer.doGenerateCalls[0]?.prompt ?? []);
    expect(writePrompt).toContain('人物状态与伏笔账本');
    expect(writePrompt).toContain('断剑缺口');

    // 编辑精修提示词携带初稿全文与「严禁删减篇幅」纪律
    const editPrompt = JSON.stringify(writer.doGenerateCalls[1]?.prompt ?? []);
    expect(editPrompt).toContain(draft);
    expect(editPrompt).toContain('严禁删减剧情段落');

    // 审校提示词要求五维 JSON
    const criticPrompt = JSON.stringify(critic.doGenerateCalls[0]?.prompt ?? []);
    expect(criticPrompt).toContain('proseQuality');
    expect(criticPrompt).toContain(edited);
  });

  it('五维审校不及格时把弱项维度注入返工循环，复审通过后收敛', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const draft = '初稿：沈青梧提剑上山。';
    const edited = '精修稿：沈青梧提剑上山，山风灌满衣袖。';
    const reworked = '返工稿：沈青梧一步跨上石阶，山风灌满衣袖，只说了三个字——「我来问剑。」';
    const writer = createScriptedModel([draft, edited, reworked]);
    const critic = createScriptedModel([AUDIT_FAIL_JSON, AUDIT_PASS_JSON]);
    const lorekeeper = createScriptedModel([SUMMARY_JSON, LEDGER_JSON]);
    const { runtime } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          template: 'deep_audit',
          enableCritic: true,
          enableSummary: true,
          maxReworkRounds: 1,
          minPassScore: 75,
        },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer, critic, lorekeeper },
      ),
    );

    expect(stages).toEqual([
      'planning',
      'writing',
      'editing',
      'reviewing',
      'reworking',
      'reviewing',
      'summarizing',
      'reconciling',
      'done',
    ]);
    expect(result.reworkCount).toBe(1);
    expect(result.contentText).toBe(reworked);
    expect(writer.doGenerateCalls).toHaveLength(3);

    // 最终报告以复审结果为准
    expect(result.auditReport?.overallScore).toBe(88);
    expect(result.auditReport?.passed).toBe(true);
    expect(result.auditReport?.ledgerUpdatesCount).toBe(2);

    // 返工提示词包含弱项维度与问题清单
    const reworkPrompt = JSON.stringify(writer.doGenerateCalls[2]?.prompt ?? []);
    expect(reworkPrompt).toContain('叙事节奏');
    expect(reworkPrompt).toContain('及格线 75');
    expect(reworkPrompt).toContain('中段推进过慢');
  });

  it('未开启审校时 auditReport 为 null，但账本校准照常执行', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const writer = createScriptedModel([
      '初稿：沈青梧提剑上山。',
      '精修稿：沈青梧提剑上山，山风灌满衣袖。',
    ]);
    const lorekeeper = createScriptedModel([LEDGER_JSON]);
    const { runtime, records } = createHarness();

    const stages: WorkflowStepStage[] = [];
    const result = await runtime.runBatchChapterWorkflow(
      buildInput('full_pipeline', {
        config: {
          ...WORKFLOW_CONFIG,
          template: 'deep_audit',
          enableCritic: false,
          enableSummary: false,
        },
      }),
      withOverrides(
        {
          onStageChange: (stage) => {
            stages.push(stage);
          },
        },
        { showrunner, writer, lorekeeper },
      ),
    );

    expect(stages).toEqual(['planning', 'writing', 'editing', 'reconciling', 'done']);
    expect(records.map((record) => record.scene)).toEqual([
      'outline-plan',
      'chapter-write',
      'chapter-edit',
      'memory-reconcile',
    ]);
    expect(result.auditReport).toBeNull();
    expect(result.criticReview).toBeNull();
    expect(result.ledgerUpdates).toHaveLength(2);
    expect(result.extractedSummary).toBeNull();
  });

  it('编辑精修阶段触及预算上限时熔断，不再执行审校与校准', async () => {
    const showrunner = createScriptedModel([OUTLINE_JSON]);
    const draft = '初稿：沈青梧提剑上山。';
    const writer = createScriptedModel([draft, '精修稿：不应被调用']);
    const critic = createScriptedModel([AUDIT_PASS_JSON]);
    const lorekeeper = createScriptedModel([SUMMARY_JSON, LEDGER_JSON]);
    const { runtime } = createHarness();

    const input = buildInput('full_pipeline', {
      config: {
        ...WORKFLOW_CONFIG,
        template: 'deep_audit',
        enableCritic: true,
        enableSummary: true,
      },
      // 一次调用 $0.00045：细纲 + 初稿后已花 $0.0009，编辑精修前即被熔断
      budget: { maxCostUsd: 0.00089, spentCostUsd: 0 },
    });

    let caught: unknown;
    try {
      await runtime.runBatchChapterWorkflow(
        input,
        withOverrides({}, { showrunner, writer, critic, lorekeeper }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BudgetExceededError);
    expect((caught as BudgetExceededError).code).toBe('BUDGET_EXCEEDED');
    // 只写完初稿：精修、审校、摘要、校准一次都没发出
    expect(writer.doGenerateCalls).toHaveLength(1);
    expect(critic.doGenerateCalls).toHaveLength(0);
    expect(lorekeeper.doGenerateCalls).toHaveLength(0);
  });
});
