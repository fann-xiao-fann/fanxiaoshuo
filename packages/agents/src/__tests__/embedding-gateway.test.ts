import { describe, expect, it } from 'vitest';
import { MockEmbeddingModelV4 } from 'ai/test';
import { testModelResponseSchema } from '@fanxiaoshuo/shared';
import {
  BudgetExceededError,
  ModelGateway,
  ModelGatewayError,
  createEmbeddingModel,
  type ResolvedModelConfig,
  type UsageLogRecordInput,
} from '../index.js';

/**
 * Change 8 · Embedding 统一网关单测：
 * 覆盖 `embedText` / `embedMany` / `testEmbeddingConnectivity` 的成功计量、
 * 预算熔断、空入参校验、Anthropic 协议拒绝与密钥脱敏。
 */

const API_KEY = 'sk-embedding-secret-key-abcdef123456';

const BASE_CONFIG: ResolvedModelConfig = {
  providerId: '44444444-4444-4444-8444-444444444444',
  providerName: 'mock-embedding-provider',
  protocol: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  apiKey: API_KEY,
  modelId: 'text-embedding-3-small',
  displayName: 'Mock Embedding Model',
  inputPricePer1m: 0.02,
  outputPricePer1m: 0,
};

/** 单条向量化的 Token 用量（1000 tokens → $0.00002）。 */
const EMBED_INPUT_TOKENS = 1000;
const EMBED_EXPECTED_COST_USD = 0.00002;

function createMockEmbeddingModel(
  vectors: readonly (readonly number[])[] = [
    [0.1, 0.2, 0.3, 0.4],
  ],
): MockEmbeddingModelV4 {
  return new MockEmbeddingModelV4({
    provider: 'mock-embedding-provider',
    modelId: 'text-embedding-3-small',
    doEmbed: {
      embeddings: vectors.map((vector) => [...vector]),
      usage: { tokens: EMBED_INPUT_TOKENS },
      warnings: [],
    },
  });
}

/** 根据入参动态返回向量的 Mock（`embedMany` 会按批分片调用，静态结果会触发数量校验失败）。 */
function createDynamicEmbeddingModel(): MockEmbeddingModelV4 {
  return new MockEmbeddingModelV4({
    provider: 'mock-embedding-provider',
    modelId: 'text-embedding-3-small',
    maxEmbeddingsPerCall: 100,
    doEmbed: async ({ values }) => ({
      embeddings: values.map((_value, index) => [index + 1, 0.5]),
      usage: { tokens: EMBED_INPUT_TOKENS },
      warnings: [],
    }),
  });
}

function createThrowingEmbeddingModel(error: unknown): MockEmbeddingModelV4 {
  return new MockEmbeddingModelV4({
    provider: 'mock-embedding-provider',
    modelId: 'text-embedding-3-small',
    doEmbed: async () => {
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

describe('createEmbeddingModel', () => {
  it('openai-compatible / openai / google 协议均可创建向量模型', () => {
    for (const protocol of ['openai-compatible', 'openai', 'google'] as const) {
      const model = createEmbeddingModel({ ...BASE_CONFIG, protocol });
      expect(model).toBeTruthy();
    }
  });

  it('anthropic 协议抛出可读的分类错误（VALIDATION_ERROR）', () => {
    let caught: unknown;
    try {
      createEmbeddingModel({ ...BASE_CONFIG, protocol: 'anthropic' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ModelGatewayError);
    const gatewayError = caught as ModelGatewayError;
    expect(gatewayError.code).toBe('VALIDATION_ERROR');
    expect(gatewayError.message).toContain('Anthropic');
    expect(gatewayError.message).toContain('Embedding');
  });
});

describe('ModelGateway.embedText', () => {
  it('成功调用后返回向量、维度与完整用量日志（输出 Token 恒为 0）', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });

    const result = await gateway.embedText({
      config: BASE_CONFIG,
      role: 'lorekeeper',
      value: '沈砚在雨夜夺下半柄断剑。',
      embeddingModelOverride: createMockEmbeddingModel(),
    });

    expect(result.embedding).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(result.dimensions).toBe(4);
    expect(result.inputTokens).toBe(EMBED_INPUT_TOKENS);
    expect(result.outputTokens).toBe(0);
    expect(result.estimatedCostUsd).toBe(EMBED_EXPECTED_COST_USD);
    expect(result.modelRef).toBe('mock-embedding-provider/text-embedding-3-small');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record?.scene).toBe('memory-embed');
    expect(record?.role).toBe('lorekeeper');
    expect(record?.inputTokens).toBe(EMBED_INPUT_TOKENS);
    expect(record?.outputTokens).toBe(0);
    expect(record?.status).toBe('success');
    expect(record?.errorCode).toBeNull();
  });

  it('允许显式覆盖业务场景（向量索引重建）', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });

    await gateway.embedText({
      config: BASE_CONFIG,
      value: '设定卡向量化',
      scene: 'memory-embed',
      embeddingModelOverride: createMockEmbeddingModel(),
    });

    expect(records[0]?.scene).toBe('memory-embed');
  });

  it('空字符串直接报 VALIDATION_ERROR，且不写入用量日志、不请求上游', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockEmbeddingModel();

    await expect(
      gateway.embedText({
        config: BASE_CONFIG,
        value: '   ',
        embeddingModelOverride: model,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    expect(records).toHaveLength(0);
    expect(model.doEmbedCalls).toHaveLength(0);
  });

  it('预算熔断：已花费达到上限时抛出 BudgetExceededError 且不请求上游', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockEmbeddingModel();

    const error = await gateway
      .embedText({
        config: BASE_CONFIG,
        value: '预算熔断测试',
        budgetContext: { runId: 'run-embed-1', maxCostUsd: 1, spentCostUsd: 1 },
        embeddingModelOverride: model,
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BudgetExceededError);
    expect((error as BudgetExceededError).code).toBe('BUDGET_EXCEEDED');
    expect(model.doEmbedCalls).toHaveLength(0);
    expect(records).toHaveLength(0);
  });

  it('上游失败时落盘脱敏日志，且绝不泄露明文 API Key', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });

    const error = await gateway
      .embedText({
        config: BASE_CONFIG,
        value: '密钥脱敏测试',
        embeddingModelOverride: createThrowingEmbeddingModel(
          new Error(`401 invalid api key ${API_KEY}`),
        ),
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ModelGatewayError);
    const message = (error as ModelGatewayError).message;
    expect(message).not.toContain(API_KEY);
    expect(message).toContain('[REDACTED]');

    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record?.status).toBe('error');
    expect(record?.errorCode).not.toBeNull();
    expect(record?.errorMessage ?? '').not.toContain(API_KEY);
    expect(record?.inputTokens).toBe(0);
    expect(record?.estimatedCostUsd).toBe(0);
  });

  it('anthropic 协议在调用阶段被拒绝并落盘脱敏失败日志', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });

    const error = await gateway
      .embedText({
        config: { ...BASE_CONFIG, protocol: 'anthropic' },
        value: '不支持的协议',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ModelGatewayError);
    expect((error as ModelGatewayError).code).toBe('VALIDATION_ERROR');
    expect((error as ModelGatewayError).message).toContain('Anthropic');
    expect(records).toHaveLength(1);
    expect(records[0]?.errorMessage ?? '').not.toContain(API_KEY);
  });
});

describe('ModelGateway.embedMany', () => {
  it('批量向量化返回顺序一致的向量与一次用量日志', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createDynamicEmbeddingModel();

    const result = await gateway.embedMany({
      config: BASE_CONFIG,
      values: ['第一条设定卡', '第二条设定卡'],
      embeddingModelOverride: model,
    });

    expect(result.embeddings).toEqual([
      [1, 0.5],
      [2, 0.5],
    ]);
    expect(result.dimensions).toBe(2);
    expect(result.inputTokens).toBe(EMBED_INPUT_TOKENS);
    expect(result.outputTokens).toBe(0);
    expect(result.modelRef).toBe('mock-embedding-provider/text-embedding-3-small');
    expect(model.doEmbedCalls).toHaveLength(1);
    expect(model.doEmbedCalls[0]?.values).toEqual(['第一条设定卡', '第二条设定卡']);

    expect(records).toHaveLength(1);
    expect(records[0]?.scene).toBe('memory-embed');
    expect(records[0]?.inputTokens).toBe(EMBED_INPUT_TOKENS);
  });

  it('空数组直接返回零用量结果，不请求上游也不写入日志', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockEmbeddingModel();

    const result = await gateway.embedMany({
      config: BASE_CONFIG,
      values: [],
      embeddingModelOverride: model,
    });

    expect(result.embeddings).toEqual([]);
    expect(result.dimensions).toBe(0);
    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.estimatedCostUsd).toBe(0);
    expect(result.latencyMs).toBe(0);
    expect(result.modelRef).toBe('mock-embedding-provider/text-embedding-3-small');
    expect(result.usageLog.scene).toBe('memory-embed');
    expect(model.doEmbedCalls).toHaveLength(0);
    expect(records).toHaveLength(0);
  });

  it('预算熔断时批量调用同样不触达上游', async () => {
    const gateway = new ModelGateway();
    const model = createMockEmbeddingModel();

    await expect(
      gateway.embedMany({
        config: BASE_CONFIG,
        values: ['预算熔断'],
        budgetContext: { maxCostUsd: 0.5, spentCostUsd: 0.5 },
        embeddingModelOverride: model,
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);

    expect(model.doEmbedCalls).toHaveLength(0);
  });
});

describe('ModelGateway.testEmbeddingConnectivity', () => {
  it('成功时回传向量维度且落盘 memory-embed 用量', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });
    const model = createMockEmbeddingModel([[0, 1, 0, 1, 0, 1, 0, 1]]);

    const result = await gateway.testEmbeddingConnectivity(BASE_CONFIG, {
      embeddingModelOverride: model,
    });

    expect(testModelResponseSchema.safeParse(result).success).toBe(true);
    expect(result.success).toBe(true);
    expect(result.replyPreview).toBe('向量连通正常（维度 8）');
    expect(result.inputTokens).toBe(EMBED_INPUT_TOKENS);
    expect(result.outputTokens).toBe(0);
    expect(result.errorCode).toBeNull();
    expect(records[0]?.scene).toBe('memory-embed');
    expect(records[0]?.role).toBeNull();
  });

  it('失败时结构化返回错误且不泄露密钥（绝不抛错）', async () => {
    const { records, logger } = collectLogger();
    const gateway = new ModelGateway({ usageLogger: logger });

    const result = await gateway.testEmbeddingConnectivity(BASE_CONFIG, {
      embeddingModelOverride: createThrowingEmbeddingModel(
        new Error(`429 rate limit for key ${API_KEY}`),
      ),
    });

    expect(testModelResponseSchema.safeParse(result).success).toBe(true);
    expect(result.success).toBe(false);
    expect(result.replyPreview).toBeNull();
    expect(result.errorCode).toBe('UPSTREAM_RATE_LIMIT');
    expect(result.errorMessage ?? '').not.toContain(API_KEY);
    expect(records[0]?.status).toBe('error');
  });

  it('anthropic 协议测通返回结构化失败（含可读中文提示）', async () => {
    const gateway = new ModelGateway();

    const result = await gateway.testEmbeddingConnectivity({
      ...BASE_CONFIG,
      protocol: 'anthropic',
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('VALIDATION_ERROR');
    expect(result.errorMessage ?? '').toContain('Anthropic');
  });
});
