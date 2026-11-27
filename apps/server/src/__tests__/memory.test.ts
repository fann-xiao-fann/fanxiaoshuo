import type {
  AiContextPreviewResponse,
  ApiError,
  BookMemoryStatusResponse,
  ChapterSummaryDto,
  ModelDto,
  ProviderDto,
  ReconcileChapterLedgerResponse,
  ReindexBookMemoryResponse,
  SemanticMemorySearchResponse,
  StoryLedgerEntryDto,
  StoryLedgerListResponse,
} from '@fanxiaoshuo/shared';
import { ModelGateway } from '@fanxiaoshuo/agents';
import { MockEmbeddingModelV4, MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { bindRole } from './helpers/ai-fixtures.js';
import { createBook, createChapter, createVolume, saveChapterContent } from './helpers/book-fixtures.js';
import { createTestServer, type TestServerContext } from './helpers/in-memory.js';

/**
 * Change 8 Wave 3A：语义记忆与人物状态 / 伏笔账本集成测试。
 *
 * 全部经 `app.inject()` 覆盖（无 Docker / PostgreSQL / Redis 依赖）：
 * - `memory/status` 覆盖率口径与 `reindex` 一致；
 * - `memory/reindex` 落盘向量 + 无模型时 409；
 * - `memory/search` 无关键词重叠时靠余弦语义召回；
 * - 账本 CRUD + 幂等 upsert；
 * - `/chapters/:chapterId/ledger/reconcile` 经 `lorekeeper` 校准落盘；
 * - `chapter-ai` 注入 `story-ledger` 且语义召回失败时优雅降级。
 */

const ROOT_EMBEDDING_TEXT = '玄天';
const ROOT_QUERY_TEXT = '寒冬';

/** 固定维度语义向量：命中语义词典返回 [1,0,0]，否则 [0,1,0]。 */
function embedVectorFor(text: string): number[] {
  return text.includes(ROOT_EMBEDDING_TEXT) || text.includes(ROOT_QUERY_TEXT)
    ? [1, 0, 0]
    : [0, 1, 0];
}

interface EmbeddingToggle {
  /** true 时所有 embedding 调用直接抛错（验证优雅降级） */
  fail: boolean;
}

function createEmbeddingModel(toggle: EmbeddingToggle): MockEmbeddingModelV4 {
  return new MockEmbeddingModelV4({
    provider: 'mock-embedding-provider',
    modelId: 'text-embedding-3-small',
    maxEmbeddingsPerCall: 100,
    doEmbed: async ({ values }) => {
      if (toggle.fail) {
        throw Object.assign(new Error('embedding upstream down'), { statusCode: 503 });
      }
      return {
        embeddings: values.map((value) => embedVectorFor(value)),
        usage: { tokens: 100 },
        warnings: [],
      };
    },
  });
}

const LEDGER_JSON = JSON.stringify({
  updates: [
    {
      entryType: 'foreshadowing',
      entityName: '青铜古镜',
      status: 'progressed',
      summary: '古镜在寒潭中被唤醒，映出前朝幻影。',
      evidence: '古镜映出前朝幻影。',
    },
    {
      entryType: 'character_state',
      entityName: '林昭',
      status: 'active',
      summary: '林昭修为突破至炼气三层，左手掌心多了一道灼痕。',
      evidence: '他握紧古镜，掌心灼痕隐隐作痛。',
    },
  ],
});

function createChatModel(toggle?: { text: string }): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock-chat-provider',
    modelId: 'mock-chat',
    doGenerate: {
      content: [{ type: 'text', text: toggle?.text ?? LEDGER_JSON }],
      finishReason: { unified: 'stop', raw: 'stop' } as const,
      usage: {
        inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 100, text: 100, reasoning: 0 },
      },
      warnings: [],
    },
  });
}

async function seedProvider(context: TestServerContext, name: string): Promise<string> {
  const response = await context.app.inject({
    method: 'POST',
    url: '/api/v1/providers',
    payload: {
      name,
      protocol: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-memory-secret-1234567890',
      isEnabled: true,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<ProviderDto>().id;
}

async function seedModel(
  context: TestServerContext,
  options: {
    providerId: string;
    modelId: string;
    displayName: string;
    modelKind?: 'chat' | 'embedding';
    isEnabled?: boolean;
  },
): Promise<ModelDto> {
  const response = await context.app.inject({
    method: 'POST',
    url: '/api/v1/models',
    payload: {
      providerId: options.providerId,
      modelId: options.modelId,
      displayName: options.displayName,
      modelKind: options.modelKind ?? 'chat',
      isEnabled: options.isEnabled ?? true,
      inputPricePer1M: 0.02,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<ModelDto>();
}

interface SeededContext {
  readonly bookId: string;
  readonly chapterId: string;
  readonly cardId: string;
}

/** 建库：Provider + 对话模型（绑定 lorekeeper）+ 可选 embedding 模型 + 设定卡 / 摘要。 */
async function setup(options: {
  readonly toggle?: EmbeddingToggle;
  readonly withEmbeddingModel?: boolean;
  readonly chapterContent?: string;
} = {}): Promise<{ context: TestServerContext; seeded: SeededContext }> {
  const toggle = options.toggle ?? { fail: false };
  const gateway = new ModelGateway({
    createLanguageModel: () => createChatModel(),
    createEmbeddingModel: () => createEmbeddingModel(toggle),
  });
  const context = await createTestServer({ gateway });

  const providerId = await seedProvider(context, '语义供应商');
  const chatModel = await seedModel(context, {
    providerId,
    modelId: 'mock-chat',
    displayName: '对话模型',
  });
  await bindRole(context, 'lorekeeper', chatModel.id);

  if (options.withEmbeddingModel !== false) {
    await seedModel(context, {
      providerId,
      modelId: 'text-embedding-3-small',
      displayName: '语义向量模型',
      modelKind: 'embedding',
    });
  }

  const book = await createBook(context.app, { title: '寒潭剑影', synopsis: '少年持剑入寒潭。' });
  const volume = await createVolume(context.app, book.id, { title: '卷一 出山' });
  const chapter = await createChapter(context.app, book.id, {
    title: '第一章 寒潭',
    volumeId: volume.id,
  });
  await saveChapterContent(context.app, chapter.id, {
    contentText:
      options.chapterContent ??
      '林昭踏入寒潭，握紧青铜古镜。古镜映出前朝幻影，掌心灼痕隐隐作痛。',
    expectedVersion: 1,
  });

  const card = await context.app.inject({
    method: 'POST',
    url: `/api/v1/books/${book.id}/cards`,
    payload: {
      category: 'item',
      title: '玄天剑诀',
      summary: '失传已久的无上剑道传承。',
      content: '传说修至大成可斩断因果。',
      aliases: ['天剑诀'],
      tags: ['剑道', '传承'],
    },
  });
  expect(card.statusCode).toBe(201);
  const cardId = card.json<{ id: string }>().id;

  const summary = await context.app.inject({
    method: 'PUT',
    url: `/api/v1/chapters/${chapter.id}/summary`,
    payload: {
      outline: '主角在寒潭边获得古镜。',
      summary: '林昭取得青铜古镜并触发前朝幻影。',
      keyEvents: ['取得古镜', '幻影初现'],
      charactersPresent: ['林昭'],
    },
  });
  expect(summary.statusCode).toBe(200);

  return { context, seeded: { bookId: book.id, chapterId: chapter.id, cardId } };
}

describe('Change 8 · 语义记忆与账本 API', () => {
  let context: TestServerContext | null = null;

  afterEach(async () => {
    await context?.app.close();
    context = null;
  });

  it('GET memory/status 统计覆盖率（与 reindex 口径一致）', async () => {
    const setupResult = await setup();
    context = setupResult.context;

    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${setupResult.seeded.bookId}/memory/status`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<BookMemoryStatusResponse>();
    expect(body.totalCards).toBe(1);
    expect(body.embeddedCards).toBe(0);
    expect(body.totalSummaries).toBe(1);
    expect(body.embeddedSummaries).toBe(0);
    expect(body.totalLedgerEntries).toBe(0);
    expect(body.activeLedgerEntries).toBe(0);
    expect(body.embeddingModelConfigured).toBe(true);
    expect(body.embeddingModelRef).toBe('语义供应商/text-embedding-3-small');
  });

  it('POST memory/reindex 批量落盘向量，未 force 时跳过已索引条目', async () => {
    const setupResult = await setup();
    context = setupResult.context;
    const bookId = setupResult.seeded.bookId;

    const first = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json<ReindexBookMemoryResponse>();
    expect(firstBody.indexedCards).toBe(1);
    expect(firstBody.indexedSummaries).toBe(1);
    expect(firstBody.skippedCards).toBe(0);
    expect(firstBody.skippedSummaries).toBe(0);
    expect(firstBody.dimensions).toBe(3);
    expect(firstBody.modelRef).toBe('语义供应商/text-embedding-3-small');
    expect(firstBody.usageLogId).toBeTruthy();
    expect(context.store.state.logs.some((log) => log.scene === 'memory-embed')).toBe(true);

    // 向量已真实落盘
    const card = context.store.state.cards.get(setupResult.seeded.cardId);
    expect(card?.embedding).toEqual([1, 0, 0]);
    expect(card?.embeddingModelRef).toBe('语义供应商/text-embedding-3-small');
    const summary = context.store.state.summaries.get(setupResult.seeded.chapterId);
    expect(summary?.embedding?.length).toBe(3);

    const second = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });
    const secondBody = second.json<ReindexBookMemoryResponse>();
    expect(secondBody.indexedCards).toBe(0);
    expect(secondBody.indexedSummaries).toBe(0);
    expect(secondBody.skippedCards).toBe(1);
    expect(secondBody.skippedSummaries).toBe(1);

    const forced = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: { force: true },
    });
    const forcedBody = forced.json<ReindexBookMemoryResponse>();
    expect(forcedBody.indexedCards).toBe(1);
    expect(forcedBody.indexedSummaries).toBe(1);

    const status = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${bookId}/memory/status`,
    });
    const statusBody = status.json<BookMemoryStatusResponse>();
    expect(statusBody.embeddedCards).toBe(1);
    expect(statusBody.embeddedSummaries).toBe(1);
  });

  it('未配置 Embedding 模型时 reindex 返回 409，search 降级为关键词', async () => {
    const setupResult = await setup({ withEmbeddingModel: false });
    context = setupResult.context;
    const bookId = setupResult.seeded.bookId;

    const status = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${bookId}/memory/status`,
    });
    expect(status.json<BookMemoryStatusResponse>().embeddingModelConfigured).toBe(false);
    expect(status.json<BookMemoryStatusResponse>().embeddingModelRef).toBeNull();

    const reindex = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });
    expect(reindex.statusCode).toBe(409);
    expect(reindex.json<ApiError>().code).toBe('EMBEDDING_MODEL_NOT_CONFIGURED');

    const search = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/search`,
      payload: { query: '玄天剑诀' },
    });
    expect(search.statusCode).toBe(200);
    const body = search.json<SemanticMemorySearchResponse>();
    expect(body.usedSemanticSearch).toBe(false);
    expect(body.embeddingModelRef).toBeNull();
    expect(body.hits[0]?.kind).toBe('card');
    expect(body.hits[0]?.matchedBy).toBe('keyword');
  });

  it('POST memory/search 在无关键词重叠时靠余弦相似度语义召回', async () => {
    const setupResult = await setup();
    context = setupResult.context;
    const bookId = setupResult.seeded.bookId;

    await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });

    // 查询与设定卡「玄天剑诀」无任何字面重叠，仅语义向量相同
    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/search`,
      payload: { query: '寒冬将至，天地肃杀', limit: 5 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<SemanticMemorySearchResponse>();
    expect(body.usedSemanticSearch).toBe(true);
    expect(body.embeddingModelRef).toBe('语义供应商/text-embedding-3-small');
    expect(body.hits.length).toBeGreaterThan(0);
    const top = body.hits[0];
    expect(top?.kind).toBe('card');
    expect(top?.id).toBe(setupResult.seeded.cardId);
    expect(top?.matchedBy).toBe('semantic');
    expect(top?.semanticScore).toBeCloseTo(1, 5);
  });

  it('账本 CRUD：幂等 upsert、筛选查询、编辑与删除', async () => {
    const setupResult = await setup();
    context = setupResult.context;
    const bookId = setupResult.seeded.bookId;
    const ledgerBase = `/api/v1/books/${bookId}/ledger`;

    const created = await context.app.inject({
      method: 'POST',
      url: ledgerBase,
      payload: {
        entryType: 'foreshadowing',
        entityName: '青铜古镜',
        status: 'planted',
        summary: '古镜来历不明，第二章提及。',
        evidence: '古镜映出前朝幻影。',
      },
    });
    expect(created.statusCode).toBe(201);
    const first = created.json<StoryLedgerEntryDto>();
    expect(first.source).toBe('manual');
    expect(first.status).toBe('planted');

    // 同 (bookId, entryType, entityName) 再写一次 → 幂等更新而非新增
    const upserted = await context.app.inject({
      method: 'POST',
      url: ledgerBase,
      payload: {
        entryType: 'foreshadowing',
        entityName: '青铜古镜',
        status: 'progressed',
        summary: '古镜已在寒潭中被唤醒。',
      },
    });
    expect(upserted.statusCode).toBe(201);
    const second = upserted.json<StoryLedgerEntryDto>();
    expect(second.id).toBe(first.id);
    expect(second.status).toBe('progressed');

    const listed = await context.app.inject({
      method: 'GET',
      url: `${ledgerBase}?entryType=foreshadowing&status=progressed&q=古镜`,
    });
    expect(listed.statusCode).toBe(200);
    const listBody = listed.json<StoryLedgerListResponse>();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.entityName).toBe('青铜古镜');

    const filteredOut = await context.app.inject({
      method: 'GET',
      url: `${ledgerBase}?q=完全不匹配的关键词`,
    });
    expect(filteredOut.json<StoryLedgerListResponse>().total).toBe(0);

    const patched = await context.app.inject({
      method: 'PATCH',
      url: `${ledgerBase}/${first.id}`,
      payload: { status: 'resolved', summary: '古镜随即碎裂，线索回收。' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<StoryLedgerEntryDto>().status).toBe('resolved');

    const missingPatch = await context.app.inject({
      method: 'PATCH',
      url: `${ledgerBase}/00000000-0000-4000-8000-000000000000`,
      payload: { status: 'resolved' },
    });
    expect(missingPatch.statusCode).toBe(404);
    expect(missingPatch.json<ApiError>().code).toBe('STORY_LEDGER_ENTRY_NOT_FOUND');

    const deleted = await context.app.inject({
      method: 'DELETE',
      url: `${ledgerBase}/${first.id}`,
    });
    expect(deleted.statusCode).toBe(204);

    const afterDelete = await context.app.inject({ method: 'GET', url: ledgerBase });
    expect(afterDelete.json<StoryLedgerListResponse>().total).toBe(0);
  });

  it('POST /chapters/:chapterId/ledger/reconcile 经 lorekeeper 校准并幂等落盘', async () => {
    const setupResult = await setup();
    context = setupResult.context;
    const { bookId, chapterId } = setupResult.seeded;

    // 预置一条已埋设伏笔，校准应推进为 progressed
    await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/ledger`,
      payload: {
        entryType: 'foreshadowing',
        entityName: '青铜古镜',
        status: 'planted',
        summary: '古镜来历不明。',
      },
    });

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapterId}/ledger/reconcile`,
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<ReconcileChapterLedgerResponse>();
    expect(body.upsertedCount).toBe(2);
    expect(body.modelRef).toBe('语义供应商/mock-chat');
    expect(body.usage.inputTokens).toBe(1000);
    expect(body.usageLogId).toBeTruthy();
    expect(context.store.state.logs.some((log) => log.scene === 'memory-reconcile')).toBe(true);

    const ledger = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${bookId}/ledger`,
    });
    const items = ledger.json<StoryLedgerListResponse>().items;
    expect(items.length).toBe(2);
    const mirror = items.find((item) => item.entityName === '青铜古镜');
    expect(mirror?.status).toBe('progressed');
    expect(mirror?.source).toBe('ai');
    expect(mirror?.lastChapterId).toBe(chapterId);
    expect(mirror?.lastChapterTitle).toBe('第一章 寒潭');

    // 仅预览（save: false）不落盘新增条目
    const preview = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapterId}/ledger/reconcile`,
      payload: { save: false },
    });
    expect(preview.statusCode).toBe(200);
    const previewBody = preview.json<ReconcileChapterLedgerResponse>();
    expect(previewBody.upsertedCount).toBe(2);
    expect(previewBody.entries[0]?.entityName).toBe('青铜古镜');
  });

  it('正文为空的章节调用 ledger/reconcile 返回 400 AI_EMPTY_CONTEXT', async () => {
    const setupResult = await setup({ chapterContent: '' });
    context = setupResult.context;

    const response = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${setupResult.seeded.chapterId}/ledger/reconcile`,
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ApiError>().code).toBe('AI_EMPTY_CONTEXT');
  });

  it('chapter-ai 上下文预览注入 story-ledger，且语义召回失败时优雅降级', async () => {
    const toggle: EmbeddingToggle = { fail: false };
    const setupResult = await setup({ toggle });
    context = setupResult.context;
    const { bookId, chapterId } = setupResult.seeded;

    await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/ledger`,
      payload: {
        entryType: 'character_state',
        entityName: '林昭',
        status: 'active',
        summary: '修为炼气三层，左手掌心有灼痕。',
        evidence: '掌心灼痕隐隐作痛。',
      },
    });

    // 先建立向量，使上下文组装尝试语义召回
    await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });

    const preview = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapterId}/ai/context-preview`,
      payload: { action: 'continue' },
    });
    expect(preview.statusCode).toBe(200);
    const previewBody = preview.json<AiContextPreviewResponse>();
    const ledgerSection = previewBody.sections.find((section) => section.key === 'story-ledger');
    expect(ledgerSection).toBeDefined();
    expect(ledgerSection?.preview).toContain('林昭');

    // 上游 embedding 抖动：预览绝不失败（静默降级为关键词召回）
    toggle.fail = true;
    const degraded = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapterId}/ai/context-preview`,
      payload: { action: 'continue' },
    });
    expect(degraded.statusCode).toBe(200);
    expect(
      degraded.json<AiContextPreviewResponse>().sections.some(
        (section) => section.key === 'story-ledger',
      ),
    ).toBe(true);

    const degradedSearch = await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/search`,
      payload: { query: '寒冬' },
    });
    expect(degradedSearch.statusCode).toBe(200);
    expect(degradedSearch.json<SemanticMemorySearchResponse>().usedSemanticSearch).toBe(false);
  });

  it('章节摘要 DTO 暴露 hasEmbedding 与 embeddingModelRef', async () => {
    const setupResult = await setup();
    context = setupResult.context;
    const { bookId, chapterId } = setupResult.seeded;

    await context.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/memory/reindex`,
      payload: {},
    });

    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/chapters/${chapterId}/summary`,
    });
    expect(response.statusCode).toBe(200);
    const summary = response.json<ChapterSummaryDto>();
    expect(summary.hasEmbedding).toBe(true);
    expect(summary.embeddingModelRef).toBe('语义供应商/text-embedding-3-small');

    const chapterSummaryText = summary;
    expect(chapterSummaryText.summary.length).toBeGreaterThan(0);
  });
});
