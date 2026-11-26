import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { referenceBlueprintDataSchema } from '@fanxiaoshuo/shared';
import {
  ModelGateway,
  deconstructReferenceBook,
  type ResolvedModelConfig,
  type UsageLogRecordInput,
} from '../index.js';

/**
 * AI 拆书执行引擎单测：
 * 覆盖 `book-deconstruct` 场景落盘、Token / 费用 / 耗时透出、结构化蓝图解析，
 * 以及上游错误原样透传与日志脱敏（不泄露明文 API Key）。
 */

const API_KEY = 'sk-deconstruct-secret-key-abcdef';

const BASE_CONFIG: ResolvedModelConfig = {
  providerId: '44444444-4444-4444-8444-444444444444',
  providerName: 'mock-provider',
  protocol: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  apiKey: API_KEY,
  modelId: 'mock-model',
  displayName: 'Mock Model',
  inputPricePer1m: 0.15,
  outputPricePer1m: 0.6,
};

/** (1000 * 0.15 + 500 * 0.6) / 1e6 */
const EXPECTED_COST_USD = 0.00045;

function mockUsage() {
  return {
    inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 500, text: 500, reasoning: 0 },
  };
}

function createMockModel(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock-provider',
    modelId: 'mock-model',
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' } as const,
      usage: mockUsage(),
      warnings: [],
    },
  });
}

function createThrowingModel(error: unknown): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock-provider',
    modelId: 'mock-model',
    doGenerate: async () => {
      throw error;
    },
  });
}

function collectLogger(): {
  records: UsageLogRecordInput[];
  logger: (record: UsageLogRecordInput) => void;
} {
  const records: UsageLogRecordInput[] = [];
  return { records, logger: (record) => records.push(record) };
}

const DECONSTRUCT_JSON = JSON.stringify({
  summary: '番茄风味的都市异能开篇：三拍推进、钩子密集。',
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
      forbiddenCliches: ['禁止嘴角勾起弧度'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级。',
      hookDensity: '每章 2–3 个钩子。',
      payoffStyle: '小爽点每章兑现一次。',
      cliffhangerFormula: '进展出现时引入新事实，制造两难。',
    },
    characterArchetypes: [
      {
        roleType: '被低估的起步者',
        traits: '观察力强。',
        dynamicWithProtagonist: '同侪竞合。',
      },
    ],
    promptDirective: '开篇 300 字内进入强冲突，章末用未完成动作收束。',
  },
});

describe('deconstructReferenceBook（经 ModelGateway 执行 AI 拆书）', () => {
  it('以 book-deconstruct 场景单次调用模型，并返回结构化蓝图、Token、费用与耗时', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockModel(DECONSTRUCT_JSON);

    const result = await deconstructReferenceBook(gateway, {
      book: {
        title: '星海旧梦',
        author: '某作者',
        platform: 'fanqie',
        genre: '都市异能',
        tags: ['都市异能'],
        synopsis: '退役飞行员卷入旧案。',
        metrics: { heatScore: '收藏 12 万' },
      },
      chapters: [
        { chapterIndex: 0, title: '第一章 降落', contentText: '主角在暴雨中迫降。' },
        { chapterIndex: 1, title: '第二章 旧案', contentText: '旧案卷宗浮出水面。' },
      ],
      role: 'showrunner',
      config: BASE_CONFIG,
      focusNote: '重点看章末钩子',
      temperature: 0.3,
      maxOutputTokens: 2_048,
      languageModelOverride: model,
    });

    expect(result.summary).toContain('三拍推进');
    expect(result.blueprint.conflictPattern.coreLoop).toContain('轻视');
    expect(result.blueprint.promptDirective).toContain('强冲突');
    expect(referenceBlueprintDataSchema.safeParse(result.blueprint).success).toBe(true);
    expect(result.analyzedChapters).toBe(2);
    expect(result.modelRef).toBe('mock-provider/mock-model');
    expect(result.inputTokens).toBe(1000);
    expect(result.outputTokens).toBe(500);
    expect(result.estimatedCostUsd).toBeCloseTo(EXPECTED_COST_USD, 8);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    expect(model.doGenerateCalls).toHaveLength(1);
    const call = model.doGenerateCalls[0];
    expect(call?.temperature).toBe(0.3);
    expect(call?.maxOutputTokens).toBe(2_048);
    const requestText = JSON.stringify(call?.prompt ?? []);
    expect(requestText).toContain('星海旧梦');
    expect(requestText).toContain('暴雨中迫降');
    expect(requestText).toContain('重点看章末钩子');
    expect(requestText).toContain('照搬或改写原著人名');

    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record?.scene).toBe('book-deconstruct');
    expect(record?.role).toBe('showrunner');
    expect(record?.status).toBe('success');
    expect(record?.modelRef).toBe('mock-provider/mock-model');
    expect(record?.inputTokens).toBe(1000);
    expect(record?.outputTokens).toBe(500);
    expect(record?.estimatedCostUsd).toBeCloseTo(EXPECTED_COST_USD, 8);
  });

  it('无样章时仅凭元信息与简介完成轻量拆书，analyzedChapters 为 0', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockModel(DECONSTRUCT_JSON);

    const result = await deconstructReferenceBook(gateway, {
      book: {
        title: '星海旧梦',
        platform: 'qidian',
        genre: '都市异能',
        synopsis: '退役飞行员卷入旧案。',
      },
      chapters: [],
      role: 'showrunner',
      config: BASE_CONFIG,
      languageModelOverride: model,
    });

    expect(result.analyzedChapters).toBe(0);
    expect(referenceBlueprintDataSchema.safeParse(result.blueprint).success).toBe(true);
    expect(records.map((record) => record.scene)).toEqual(['book-deconstruct']);

    const requestText = JSON.stringify(model.doGenerateCalls[0]?.prompt ?? []);
    expect(requestText).toContain('未提供样章正文');
    expect(requestText).toContain('起点风味');
  });

  it('模型返回纯文本时确定性降级为合法蓝图，不抛异常', async () => {
    const { logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockModel('这次拆书只能给出文字结论：三章节奏紧凑，章末钩子有力。');

    const result = await deconstructReferenceBook(gateway, {
      book: { title: '星海旧梦', platform: 'jjwxc' },
      chapters: [{ chapterIndex: 0, title: '第一章', contentText: '样章正文。' }],
      role: 'showrunner',
      config: BASE_CONFIG,
      languageModelOverride: model,
    });

    expect(result.summary).toContain('三章节奏紧凑');
    expect(referenceBlueprintDataSchema.safeParse(result.blueprint).success).toBe(true);
  });

  it('上游错误原样透传且错误信息脱敏（不泄露明文 API Key）', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const upstreamError = Object.assign(
      new Error(`401 Unauthorized: invalid api key ${API_KEY}`),
      { statusCode: 401 },
    );

    await expect(
      deconstructReferenceBook(gateway, {
        book: { title: '星海旧梦', platform: 'fanqie' },
        chapters: [],
        role: 'showrunner',
        config: BASE_CONFIG,
        languageModelOverride: createThrowingModel(upstreamError),
      }),
    ).rejects.toMatchObject({ name: 'ModelGatewayError', code: 'UPSTREAM_AUTH_ERROR' });

    expect(records).toHaveLength(1);
    expect(records[0]?.scene).toBe('book-deconstruct');
    expect(records[0]?.status).toBe('error');
    expect(records[0]?.errorMessage ?? '').not.toContain(API_KEY);
  });
});
