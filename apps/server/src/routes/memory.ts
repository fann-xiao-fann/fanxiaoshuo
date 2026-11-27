import {
  API_ERROR_CODES,
  USAGE_SCENES,
  bookMemoryStatusResponseSchema,
  createStoryLedgerEntrySchema,
  isActiveStoryLedgerStatus,
  reconcileChapterLedgerResponseSchema,
  reconcileChapterLedgerSchema,
  reindexBookMemoryResponseSchema,
  reindexBookMemorySchema,
  semanticMemorySearchResponseSchema,
  semanticMemorySearchSchema,
  storyLedgerListQuerySchema,
  storyLedgerListResponseSchema,
  updateStoryLedgerEntrySchema,
  type BookMemoryStatusResponse,
  type ReconcileChapterLedgerResponse,
  type ReindexBookMemoryResponse,
  type SemanticMemorySearchResponse,
  type SemanticMemorySearchHit,
  type StoryLedgerEntryDto,
  type StoryLedgerListResponse,
} from '@fanxiaoshuo/shared';
import {
  buildLedgerReconcilePrompts,
  cosineSimilarity,
  parseLedgerReconciliation,
  type UsageLogRecordInput,
} from '@fanxiaoshuo/agents';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
import {
  toStoryLedgerEntryDto,
} from '../mapping/dto.js';
import type {
  ChapterSummaryRecord,
  KnowledgeCardRecord,
  StoryLedgerEntryRecord,
} from '../repositories/types.js';
import {
  requireDefaultEmbeddingModel,
  resolveDefaultEmbeddingModel,
  resolveRoleModel,
  type ResolvedEmbeddingModel,
} from '../services/model-resolver.js';
import type { ServerDependencies } from '../server-deps.js';
import {
  chapterNotFound,
  requireActiveBookAggregate,
  requireActiveChapter,
} from './book-helpers.js';
import { parseIdParam, parseOrThrow } from './helpers.js';

/**
 * `/api/v1/books/:bookId/memory/*`、`/api/v1/books/:bookId/ledger*` 与
 * `/api/v1/chapters/:chapterId/ledger/reconcile` 路由（Change 8）。
 *
 * 设计红线：
 * - 全部 LLM / Embedding 调用必须经 `deps.gateway` 并落盘 `llm_usage_logs`；
 * - 未配置启用中的 Embedding 模型时，`reindex` 返回 `409 EMBEDDING_MODEL_NOT_CONFIGURED`，
 *   而 `search` 与章内上下文一律**静默降级为关键词召回**（零报错、零阻断）；
 * - 账本以 `(bookId, entryType, entityName)` 幂等 upsert，人工与 AI 校准共用同一行。
 */

/* -------------------------------------------------------------------------- */
/*                              文本与相似度工具                              */
/* -------------------------------------------------------------------------- */

/** 设定卡正文参与向量化的最大字符数（与设计稿「正文前 800 字」一致）。 */
const CARD_CONTENT_EMBED_CHARS = 800;

/** 账本最近出场章节标题的字数上限（与 `last_chapter_title` 列宽度一致）。 */
const MAX_LEDGER_CHAPTER_TITLE_LENGTH = 120;

/** 命中片段 / 标题的展示截断长度（与共享契约上限对齐）。 */
const MAX_HIT_SNIPPET_LENGTH = 600;
const MAX_HIT_TITLE_LENGTH = 200;
const MAX_HIT_CATEGORY_LENGTH = 64;

/** 关键词召回基础得分（略低于任何正余弦相似度，保证语义命中优先）。 */
const KEYWORD_ONLY_SCORE = 0.5;

/** 章内检索时，语义命中额外加分（余弦 -1~1 → 0~1 后叠加）。 */
const SEMANTIC_WEIGHT = 1;

/** 截断文本（超长时补省略号，保持总长不超上限）。 */
function clip(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** 大小写不敏感的包含判定（关键词召回）。 */
function containsKeyword(haystack: readonly string[], keyword: string): boolean {
  if (keyword.length === 0) {
    return false;
  }
  return haystack.some((item) => item.toLowerCase().includes(keyword));
}

/** 设定卡文本集合（标题 + 别名 + 标签 + 摘要 + 正文）。 */
function cardKeywordHaystack(card: KnowledgeCardRecord): string[] {
  return [card.title, card.summary, card.content, ...card.aliases, ...card.tags];
}

/** 章节摘要文本集合（章节标题 + 摘要 + 关键事件）。 */
function summaryKeywordHaystack(
  summary: ChapterSummaryRecord,
  chapterTitle: string,
): string[] {
  return [chapterTitle, summary.summary, summary.outline, ...summary.keyEvents];
}

/** 账本条目文本集合（实体名称 + 状态摘要 + 证据）。 */
function ledgerKeywordHaystack(entry: StoryLedgerEntryRecord): string[] {
  return [entry.entityName, entry.summary, entry.evidence];
}

/** 设定卡向量化文本（标题 + 别名 + 标签 + 摘要 + 正文前 800 字）。 */
function buildCardEmbeddingText(card: KnowledgeCardRecord): string {
  const content = card.content.trim().slice(0, CARD_CONTENT_EMBED_CHARS);
  return [
    card.title,
    card.aliases.join('、'),
    card.tags.join('、'),
    card.summary,
    content,
  ]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n');
}

/** 章节摘要向量化文本（章节标题 + 摘要 + 关键事件）。 */
function buildSummaryEmbeddingText(
  summary: ChapterSummaryRecord,
  chapterTitle: string,
): string {
  return [chapterTitle, summary.summary, summary.keyEvents.join('；')]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n');
}

/** 章节摘要是否具备可向量化文本（与 `reindex` 与 `status` 口径一致）。 */
function hasEmbeddableSummaryText(summary: ChapterSummaryRecord): boolean {
  return summary.summary.trim().length > 0 || summary.keyEvents.some((e) => e.trim().length > 0);
}

/** 余弦相似度 → 融合得分（-1~1 线性映射到 0~1，越大越相关）。 */
function toSemanticScore(similarity: number): number {
  return ((similarity + 1) / 2) * SEMANTIC_WEIGHT;
}

/* -------------------------------------------------------------------------- */
/*                                检索结果构建                                 */
/* -------------------------------------------------------------------------- */

interface ScoredHit {
  readonly hit: SemanticMemorySearchHit;
}

/**
 * 构建一条混合检索命中：
 * - 有关键词命中且向量可用 → `hybrid`；
 * - 仅向量命中 → `semantic`；
 * - 仅关键词命中 / 无向量模型 → `keyword`。
 */
function buildHit(options: {
  readonly kind: SemanticMemorySearchHit['kind'];
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly categoryOrType: string;
  readonly keywordMatched: boolean;
  readonly similarity: number | null;
}): ScoredHit {
  const semanticScore = options.similarity;
  const matchedBy: SemanticMemorySearchHit['matchedBy'] =
    semanticScore !== null && options.keywordMatched
      ? 'hybrid'
      : semanticScore !== null
        ? 'semantic'
        : 'keyword';

  const semanticPart = semanticScore === null ? 0 : toSemanticScore(semanticScore);
  const keywordPart = options.keywordMatched ? KEYWORD_ONLY_SCORE : 0;
  const score = semanticScore === null ? keywordPart : Math.max(semanticPart, keywordPart);

  return {
    hit: {
      kind: options.kind,
      id: options.id,
      title: clip(options.title, MAX_HIT_TITLE_LENGTH) || '(未命名)',
      snippet: clip(options.snippet, MAX_HIT_SNIPPET_LENGTH),
      categoryOrType: clip(options.categoryOrType, MAX_HIT_CATEGORY_LENGTH),
      score: Number.isFinite(score) ? Math.max(0, score) : 0,
      semanticScore: semanticScore === null ? null : Number(semanticScore.toFixed(6)),
      matchedBy,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                             账本 DTO 便捷映射                              */
/* -------------------------------------------------------------------------- */

function toLedgerDto(record: StoryLedgerEntryRecord): StoryLedgerEntryDto {
  return toStoryLedgerEntryDto(record);
}

/** 读取账本条目并校验归属，不存在抛 404。 */
async function requireLedgerEntry(
  deps: ServerDependencies,
  bookId: string,
  entryId: string,
): Promise<StoryLedgerEntryRecord> {
  const entry = await deps.storyLedger.findById(entryId);
  if (!entry || entry.bookId !== bookId) {
    throw new ApiError(
      API_ERROR_CODES.STORY_LEDGER_ENTRY_NOT_FOUND,
      '账本条目不存在或不属于目标书籍。',
    );
  }
  return entry;
}

/* -------------------------------------------------------------------------- */
/*                                   路由注册                                  */
/* -------------------------------------------------------------------------- */

/** 挂载 Change 8 语义记忆与账本相关接口。 */
export function registerMemoryRoutes(app: FastifyInstance, deps: ServerDependencies): void {
  const booksBase = '/api/v1/books';

  /* --------------------------- 语义索引状态 --------------------------- */
  app.get(`${booksBase}/:bookId/memory/status`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    await requireActiveBookAggregate(deps, bookId);

    const [cards, summaries, ledger] = await Promise.all([
      deps.knowledgeCards.listByBook(bookId),
      deps.chapterSummaries.listByBook(bookId),
      deps.storyLedger.listByBook(bookId),
    ]);

    const embeddingModel = await resolveDefaultEmbeddingModel(deps);

    const response: BookMemoryStatusResponse = {
      bookId,
      totalCards: cards.length,
      embeddedCards: cards.filter((card) => (card.embedding?.length ?? 0) > 0).length,
      // 与 `reindex` 同口径：仅统计具备可向量化文本的摘要
      totalSummaries: summaries.filter(hasEmbeddableSummaryText).length,
      embeddedSummaries: summaries.filter(
        (summary) => hasEmbeddableSummaryText(summary) && (summary.embedding?.length ?? 0) > 0,
      ).length,
      totalLedgerEntries: ledger.length,
      activeLedgerEntries: ledger.filter((entry) => isActiveStoryLedgerStatus(entry.status)).length,
      embeddingModelConfigured: embeddingModel !== null,
      embeddingModelRef: embeddingModel ? embeddingModel.modelRef : null,
    };

    return bookMemoryStatusResponseSchema.parse(response);
  });

  /* --------------------------- 向量索引重建 --------------------------- */
  app.post(`${booksBase}/:bookId/memory/reindex`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const input = parseOrThrow(reindexBookMemorySchema, request.body ?? {});
    await requireActiveBookAggregate(deps, bookId);

    // 无可用向量模型 → 409（显式 modelId 非向量模型 / 停用等错误由解析器抛出）
    const resolved = await requireDefaultEmbeddingModel(deps, input.modelId);

    const cards = await deps.knowledgeCards.listByBook(bookId);
    const summaries = await deps.chapterSummaries.listByBook(bookId);
    const chapterMetas = await deps.chapters.listByBook(bookId, 'active');
    const titleByChapter = new Map(chapterMetas.map((meta) => [meta.id, meta.title]));

    const pendingCards: KnowledgeCardRecord[] = [];
    let skippedCards = 0;
    for (const card of cards) {
      const alreadyEmbedded =
        (card.embedding?.length ?? 0) > 0 && card.embeddingModelRef === resolved.modelRef;
      if (!input.force && alreadyEmbedded) {
        skippedCards += 1;
        continue;
      }
      if (buildCardEmbeddingText(card).length === 0) {
        skippedCards += 1;
        continue;
      }
      pendingCards.push(card);
    }

    const pendingSummaries: { summary: ChapterSummaryRecord; text: string }[] = [];
    let skippedSummaries = 0;
    for (const summary of summaries) {
      if (!hasEmbeddableSummaryText(summary)) {
        skippedSummaries += 1;
        continue;
      }
      const alreadyEmbedded =
        (summary.embedding?.length ?? 0) > 0 && summary.embeddingModelRef === resolved.modelRef;
      if (!input.force && alreadyEmbedded) {
        skippedSummaries += 1;
        continue;
      }
      const chapterTitle = titleByChapter.get(summary.chapterId) ?? '';
      pendingSummaries.push({
        summary,
        text: buildSummaryEmbeddingText(summary, chapterTitle),
      });
    }

    const values = [
      ...pendingCards.map((card) => buildCardEmbeddingText(card)),
      ...pendingSummaries.map((item) => item.text),
    ];

    let usageLogId: string | null = null;
    const usageLogger = async (record: UsageLogRecordInput): Promise<void> => {
      const inserted = await deps.usageLogs.insert(record);
      usageLogId = inserted.id;
    };

    const embedded = await deps.gateway.embedMany({
      config: resolved.config,
      values,
      scene: USAGE_SCENES.memoryEmbed,
      usageLogger,
    });

    const cardEmbeddings = embedded.embeddings.slice(0, pendingCards.length);
    const summaryEmbeddings = embedded.embeddings.slice(pendingCards.length);

    for (const [index, card] of pendingCards.entries()) {
      const embedding = cardEmbeddings[index];
      if (!embedding || embedding.length === 0) {
        continue;
      }
      await deps.knowledgeCards.updateEmbedding(card.id, embedding, embedded.modelRef);
    }
    for (const [index, item] of pendingSummaries.entries()) {
      const embedding = summaryEmbeddings[index];
      if (!embedding || embedding.length === 0) {
        continue;
      }
      await deps.chapterSummaries.updateEmbedding(
        item.summary.chapterId,
        embedding,
        embedded.modelRef,
      );
    }

    const response: ReindexBookMemoryResponse = {
      bookId,
      indexedCards: pendingCards.length,
      indexedSummaries: pendingSummaries.length,
      skippedCards,
      skippedSummaries,
      modelRef: embedded.modelRef,
      dimensions: embedded.dimensions,
      inputTokens: embedded.inputTokens,
      estimatedCostUsd: embedded.estimatedCostUsd,
      latencyMs: embedded.latencyMs,
      usageLogId,
    };

    return reindexBookMemoryResponseSchema.parse(response);
  });

  /* ---------------------------- 混合语义检索 ---------------------------- */
  app.post(`${booksBase}/:bookId/memory/search`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const input = parseOrThrow(semanticMemorySearchSchema, request.body ?? {});
    await requireActiveBookAggregate(deps, bookId);

    const [cards, summaries, ledger, chapterMetas] = await Promise.all([
      deps.knowledgeCards.listByBook(bookId),
      deps.chapterSummaries.listByBook(bookId),
      deps.storyLedger.listByBook(bookId),
      deps.chapters.listByBook(bookId, 'active'),
    ]);
    const titleByChapter = new Map(chapterMetas.map((meta) => [meta.id, meta.title]));

    const hasAnyVector =
      cards.some((card) => (card.embedding?.length ?? 0) > 0) ||
      summaries.some((summary) => (summary.embedding?.length ?? 0) > 0);

    // 优雅降级：模型未配置 / 无任何向量 / 上游抖动 → queryEmbedding = null，绝不失败
    let queryEmbedding: number[] | null = null;
    let embeddingModelRef: string | null = null;
    if (hasAnyVector) {
      try {
        const resolved = await resolveDefaultEmbeddingModel(deps);
        if (resolved) {
          const embedded = await deps.gateway.embedText({
            config: resolved.config,
            value: input.query,
            scene: USAGE_SCENES.memoryEmbed,
            usageLogger: async (record: UsageLogRecordInput) => {
              await deps.usageLogs.insert(record);
            },
          });
          queryEmbedding = embedded.embedding;
          embeddingModelRef = embedded.modelRef;
        }
      } catch {
        queryEmbedding = null;
        embeddingModelRef = null;
      }
    }

    const keyword = input.query.trim().toLowerCase();
    const hits: ScoredHit[] = [];

    for (const card of cards) {
      const similarity =
        queryEmbedding && card.embedding
          ? cosineSimilarity(queryEmbedding, card.embedding)
          : null;
      const keywordMatched = containsKeyword(cardKeywordHaystack(card), keyword);
      if (similarity === null && !keywordMatched) {
        continue;
      }
      hits.push(
        buildHit({
          kind: 'card',
          id: card.id,
          title: card.title,
          snippet: card.summary.length > 0 ? card.summary : card.content,
          categoryOrType: card.category,
          keywordMatched,
          similarity,
        }),
      );
    }

    for (const summary of summaries) {
      if (!hasEmbeddableSummaryText(summary)) {
        continue;
      }
      const chapterTitle = titleByChapter.get(summary.chapterId) ?? '';
      const similarity =
        queryEmbedding && summary.embedding
          ? cosineSimilarity(queryEmbedding, summary.embedding)
          : null;
      const keywordMatched = containsKeyword(summaryKeywordHaystack(summary, chapterTitle), keyword);
      if (similarity === null && !keywordMatched) {
        continue;
      }
      hits.push(
        buildHit({
          kind: 'summary',
          id: summary.chapterId,
          title: chapterTitle.length > 0 ? chapterTitle : '（未命名章节）',
          snippet: summary.summary.length > 0 ? summary.summary : summary.keyEvents.join('；'),
          categoryOrType: '',
          keywordMatched,
          similarity,
        }),
      );
    }

    for (const entry of ledger) {
      const keywordMatched = containsKeyword(ledgerKeywordHaystack(entry), keyword);
      if (!keywordMatched) {
        continue;
      }
      hits.push(
        buildHit({
          kind: 'ledger',
          id: entry.id,
          title: entry.entityName,
          snippet: entry.summary.length > 0 ? entry.summary : entry.evidence,
          categoryOrType: entry.entryType,
          keywordMatched,
          similarity: null,
        }),
      );
    }

    hits.sort((left, right) => {
      const diff = right.hit.score - left.hit.score;
      if (diff !== 0) {
        return diff;
      }
      return left.hit.title.localeCompare(right.hit.title, 'zh-Hans-CN');
    });

    const response: SemanticMemorySearchResponse = {
      query: input.query,
      usedSemanticSearch: queryEmbedding !== null,
      embeddingModelRef,
      hits: hits.slice(0, input.limit).map((item) => item.hit),
    };

    return semanticMemorySearchResponseSchema.parse(response);
  });

  /* ------------------------------ 账本列表 ------------------------------ */
  app.get(`${booksBase}/:bookId/ledger`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const query = parseOrThrow(storyLedgerListQuerySchema, request.query ?? {});
    await requireActiveBookAggregate(deps, bookId);

    const items = await deps.storyLedger.listByBook(bookId, {
      ...(query.entryType === undefined ? {} : { entryType: query.entryType }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.q === undefined ? {} : { q: query.q }),
    });

    const response: StoryLedgerListResponse = {
      items: items.map(toLedgerDto),
      total: items.length,
    };
    return storyLedgerListResponseSchema.parse(response);
  });

  /* ---------------------- 账本新增 / 幂等更新（201） ---------------------- */
  app.post(`${booksBase}/:bookId/ledger`, async (request, reply) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const input = parseOrThrow(createStoryLedgerEntrySchema, request.body ?? {});
    await requireActiveBookAggregate(deps, bookId);

    let lastChapterTitle = input.lastChapterTitle ?? '';
    if (input.lastChapterId !== undefined && input.lastChapterId !== null) {
      const chapter = await deps.chapters.findById(input.lastChapterId);
      if (!chapter || chapter.deletedAt !== null || chapter.bookId !== bookId) {
        throw chapterNotFound('关联的最近出场章节不存在、已在回收站中或不属于该书籍。');
      }
      if (lastChapterTitle.trim().length === 0) {
        lastChapterTitle = chapter.title;
      }
    }

    const record = await deps.storyLedger.upsert({
      bookId,
      entryType: input.entryType,
      entityName: input.entityName,
      status: input.status,
      summary: input.summary,
      evidence: input.evidence,
      lastChapterId: input.lastChapterId ?? null,
      lastChapterTitle: clip(lastChapterTitle, MAX_LEDGER_CHAPTER_TITLE_LENGTH),
      source: 'manual',
    });

    return reply.status(201).send(toLedgerDto(record));
  });

  /* ------------------------------ 账本编辑 ------------------------------ */
  app.patch(`${booksBase}/:bookId/ledger/:entryId`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const entryId = parseIdParam(request.params, 'entryId');
    const input = parseOrThrow(updateStoryLedgerEntrySchema, request.body ?? {});
    await requireActiveBookAggregate(deps, bookId);
    await requireLedgerEntry(deps, bookId, entryId);

    let lastChapterTitle = input.lastChapterTitle;
    if (input.lastChapterId !== undefined && input.lastChapterId !== null) {
      const chapter = await deps.chapters.findById(input.lastChapterId);
      if (!chapter || chapter.deletedAt !== null || chapter.bookId !== bookId) {
        throw chapterNotFound('关联的最近出场章节不存在、已在回收站中或不属于该书籍。');
      }
      if (lastChapterTitle === undefined || lastChapterTitle.trim().length === 0) {
        lastChapterTitle = chapter.title;
      }
    }

    const updated = await deps.storyLedger.update(entryId, {
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      ...(input.lastChapterId === undefined ? {} : { lastChapterId: input.lastChapterId }),
      ...(lastChapterTitle === undefined
        ? {}
        : {
            lastChapterTitle: clip(lastChapterTitle, MAX_LEDGER_CHAPTER_TITLE_LENGTH),
          }),
    });

    if (!updated) {
      throw new ApiError(
        API_ERROR_CODES.STORY_LEDGER_ENTRY_NOT_FOUND,
        '账本条目不存在或不属于目标书籍。',
      );
    }
    return toLedgerDto(updated);
  });

  /* ------------------------------ 账本删除 ------------------------------ */
  app.delete(`${booksBase}/:bookId/ledger/:entryId`, async (request, reply) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const entryId = parseIdParam(request.params, 'entryId');
    await requireActiveBookAggregate(deps, bookId);
    await requireLedgerEntry(deps, bookId, entryId);

    const deleted = await deps.storyLedger.delete(entryId);
    if (!deleted) {
      throw new ApiError(
        API_ERROR_CODES.STORY_LEDGER_ENTRY_NOT_FOUND,
        '账本条目不存在或不属于目标书籍。',
      );
    }
    return reply.status(204).send();
  });

  /* ------------------------- 章节账本 AI 校准 ------------------------- */
  app.post('/api/v1/chapters/:chapterId/ledger/reconcile', async (request) => {
    const chapterId = parseIdParam(request.params, 'chapterId');
    const input = parseOrThrow(reconcileChapterLedgerSchema, request.body ?? {});
    const chapter = await requireActiveChapter(deps, chapterId);
    const book = await requireActiveBookAggregate(deps, chapter.bookId);

    if (chapter.contentText.trim().length === 0) {
      throw new ApiError(
        API_ERROR_CODES.AI_EMPTY_CONTEXT,
        '本章正文为空，无法校准人物状态与伏笔账本，请先写入正文后再试。',
      );
    }

    const resolved = await resolveRoleModel(deps, 'lorekeeper');
    const existing = await deps.storyLedger.listByBook(chapter.bookId);

    const prompts = buildLedgerReconcilePrompts({
      bookTitle: book.book.title,
      chapterTitle: chapter.title,
      contentText: chapter.contentText,
      existingLedger: existing.map((entry) => ({
        id: entry.id,
        entityName: entry.entityName,
        entryType: entry.entryType,
        status: entry.status,
        summary: entry.summary,
        evidence: entry.evidence,
        lastChapterTitle: entry.lastChapterTitle,
      })),
      ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
    });

    let usageLogId: string | null = null;
    const usageLogger = async (record: UsageLogRecordInput): Promise<void> => {
      const inserted = await deps.usageLogs.insert(record);
      usageLogId = inserted.id;
    };

    const result = await deps.gateway.generateText({
      config: resolved.config,
      system: prompts.system,
      prompt: prompts.prompt,
      role: 'lorekeeper',
      scene: USAGE_SCENES.memoryReconcile,
      temperature: input.temperature ?? resolved.temperature,
      ...(resolved.maxTokens === null ? {} : { maxOutputTokens: resolved.maxTokens }),
      usageLogger,
    });

    const updates = parseLedgerReconciliation(result.text);
    const entries: StoryLedgerEntryDto[] = [];

    if (input.save !== false) {
      for (const update of updates) {
        const record = await deps.storyLedger.upsert({
          bookId: chapter.bookId,
          entryType: update.entryType,
          entityName: update.entityName,
          status: update.status,
          summary: update.summary,
          evidence: update.evidence,
          lastChapterId: chapter.id,
          lastChapterTitle: clip(chapter.title, MAX_LEDGER_CHAPTER_TITLE_LENGTH),
          source: 'ai',
        });
        entries.push(toLedgerDto(record));
      }
    } else {
      // 仅预览：用已有条目 / 虚拟新条目回填，不写入数据库
      for (const update of updates) {
        const existingEntry = existing.find(
          (entry) =>
            entry.entryType === update.entryType && entry.entityName === update.entityName,
        );
        if (existingEntry) {
          entries.push(
            toLedgerDto({
              ...existingEntry,
              status: update.status,
              summary: update.summary,
              evidence: update.evidence,
              lastChapterId: chapter.id,
              lastChapterTitle: clip(chapter.title, MAX_LEDGER_CHAPTER_TITLE_LENGTH),
              source: 'ai',
            }),
          );
        }
      }
    }

    const response: ReconcileChapterLedgerResponse = {
      upsertedCount: entries.length,
      entries,
      usage: {
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimatedCostUsd: result.estimatedCostUsd,
        latencyMs: result.latencyMs,
      },
      modelRef: result.modelRef,
      usageLogId,
    };

    return reconcileChapterLedgerResponseSchema.parse(response);
  });
}

/** 供 `chapter-ai.ts` 复用的语义查询向量计算（失败一律静默降级为 `null`）。 */
export async function tryComputeQueryEmbedding(
  deps: ServerDependencies,
  queryText: string,
  hasVectors: boolean,
): Promise<{ embedding: number[] | null; modelRef: string | null }> {
  if (!hasVectors || queryText.trim().length === 0) {
    return { embedding: null, modelRef: null };
  }
  try {
    const resolved: ResolvedEmbeddingModel | null = await resolveDefaultEmbeddingModel(deps);
    if (!resolved) {
      return { embedding: null, modelRef: null };
    }
    const embedded = await deps.gateway.embedText({
      config: resolved.config,
      value: queryText,
      scene: USAGE_SCENES.memoryEmbed,
      usageLogger: async (record: UsageLogRecordInput) => {
        await deps.usageLogs.insert(record);
      },
    });
    return { embedding: embedded.embedding, modelRef: embedded.modelRef };
  } catch {
    return { embedding: null, modelRef: null };
  }
}
