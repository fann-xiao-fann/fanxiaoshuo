import {
  API_ERROR_CODES,
  DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_TEXT_BYTES,
  REFERENCE_TITLE_MAX_LENGTH,
  bookReferenceBindingResponseSchema,
  createReferenceBookSchema,
  deconstructReferenceBookSchema,
  importReferenceCatalogResponseSchema,
  importReferenceCatalogSchema,
  importReferenceEpubSchema,
  importReferenceTextSchema,
  referenceBlueprintDtoSchema,
  referenceBlueprintListQuerySchema,
  referenceBlueprintListResponseSchema,
  referenceBookDetailSchema,
  referenceBookListQuerySchema,
  referenceBookListResponseSchema,
  referenceChapterDetailSchema,
  parseReferenceCatalogCsv,
  splitReferenceTextChapters,
  updateBookReferenceBindingSchema,
  updateReferenceBlueprintSchema,
  type BookReferenceBindingResponse,
  type ImportReferenceCatalogItem,
  type ReferenceBookDetail,
  type ReferenceBookMetrics,
  type ReferenceBookSummary,
} from '@fanxiaoshuo/shared';
import {
  deconstructReferenceBook,
  type DeconstructChapterInput,
} from '@fanxiaoshuo/agents';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
import {
  toReferenceBlueprintDto,
  toReferenceBookDetailDto,
  toReferenceBookSummaryDto,
  toReferenceChapterDetailDto,
} from '../mapping/dto.js';
import type {
  CreateReferenceBookRecordInput,
  ReferenceBlueprintRecord,
  ReferenceBookRecord,
  ReferenceChapterMetaRecord,
} from '../repositories/types.js';
import { decodeBase64Bytes, decodeUploadedText } from '../services/text-decoder.js';
import { parseEpubBuffer } from '../services/epub-parser.js';
import { resolveRoleModel } from '../services/model-resolver.js';
import type { ServerDependencies } from '../server-deps.js';
import { requireActiveBookAggregate } from './book-helpers.js';
import { parseIdParam, parseOrThrow, toGatewayApiError } from './helpers.js';

/**
 * `/api/v1/library/*` 与 `/api/v1/books/:bookId/reference-blueprint` 参考书库路由（Change 6）。
 *
 * 契约唯一真相来源：`packages/shared/src/schemas/library.ts` +
 * `packages/shared/src/constants/library.ts` + `packages/shared/src/utils/reference-import.ts`。
 *
 * 合规边界：只接受 4 种本地输入通道（TXT/Markdown 文本与文件、标准 EPUB、
 * 市场书单 CSV/JSON、手工录入），绝不内置任何外部网络爬虫；
 * 所有 AI 拆书调用 100% 经 `deps.gateway`（`scene = 'book-deconstruct'`）并落盘用量审计。
 */

/** 导入路由的请求体上限（6 MB，容纳 4 MB 原文经 Base64 膨胀后的载荷）。 */
const IMPORT_BODY_LIMIT = 6 * 1024 * 1024;

/** 拆书蓝图默认标题后缀。 */
const BLUEPRINT_TITLE_SUFFIX = ' · 拆书蓝图';

function referenceBookNotFound(): ApiError {
  return new ApiError(API_ERROR_CODES.REFERENCE_BOOK_NOT_FOUND, '参考书不存在或已被删除。');
}

function referenceChapterNotFound(): ApiError {
  return new ApiError(
    API_ERROR_CODES.REFERENCE_CHAPTER_NOT_FOUND,
    '参考书样章不存在，或不属于该参考书。',
  );
}

function referenceBlueprintNotFound(): ApiError {
  return new ApiError(
    API_ERROR_CODES.REFERENCE_BLUEPRINT_NOT_FOUND,
    '拆书蓝图不存在或已被删除。',
  );
}

function importInvalid(message: string, cause?: unknown): ApiError {
  return new ApiError(
    API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    message,
    cause === undefined ? {} : { cause },
  );
}

/** 读取参考书，不存在抛 404。 */
async function requireReferenceBook(
  deps: ServerDependencies,
  referenceBookId: string,
): Promise<ReferenceBookRecord> {
  const book = await deps.referenceLibrary.findBookById(referenceBookId);
  if (!book) {
    throw referenceBookNotFound();
  }
  return book;
}

/** 读取拆书蓝图，不存在抛 404。 */
async function requireBlueprint(
  deps: ServerDependencies,
  blueprintId: string,
): Promise<ReferenceBlueprintRecord> {
  const blueprint = await deps.referenceLibrary.findBlueprintById(blueprintId);
  if (!blueprint) {
    throw referenceBlueprintNotFound();
  }
  return blueprint;
}

/** 组装参考书详情 DTO（样章目录 + 由本书拆出的蓝图，均不含正文）。 */
async function loadBookDetail(
  deps: ServerDependencies,
  book: ReferenceBookRecord,
): Promise<ReferenceBookDetail> {
  const [chapters, blueprints] = await Promise.all([
    deps.referenceLibrary.listChapters(book.id),
    deps.referenceLibrary.listBlueprintsByBook(book.id),
  ]);
  return toReferenceBookDetailDto(book, chapters, blueprints);
}

/** 书单指标归一（仅保留已提供字段，避免向 jsonb 写入无意义的 undefined）。 */
function toCatalogMetrics(item: ImportReferenceCatalogItem): ReferenceBookMetrics {
  return {
    ...(item.wordCountHint === undefined ? {} : { wordCountHint: item.wordCountHint }),
    ...(item.rating === undefined ? {} : { rating: item.rating }),
    ...(item.heatScore === undefined ? {} : { heatScore: item.heatScore }),
    ...(item.statusLabel === undefined ? {} : { statusLabel: item.statusLabel }),
    ...(item.notes === undefined ? {} : { notes: item.notes }),
  };
}

/**
 * JSON 书单条目未标注平台时使用请求级 `defaultPlatform`。
 *
 * 必须在 Zod 校验前预处理：契约中条目 `platform` 有 `'other'` 默认值，
 * 校验后再回填将无法区分「未提供」与「显式指定 other」。
 */
function applyCatalogDefaultPlatform(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return body;
  }
  const record = body as Record<string, unknown>;
  if (record['format'] !== 'json' || !Array.isArray(record['items'])) {
    return body;
  }
  const defaultPlatform = record['defaultPlatform'];
  if (typeof defaultPlatform !== 'string' || defaultPlatform.length === 0) {
    return body;
  }
  return {
    ...record,
    items: record['items'].map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        return item;
      }
      const itemRecord = item as Record<string, unknown>;
      return itemRecord['platform'] === undefined
        ? { ...itemRecord, platform: defaultPlatform }
        : item;
    }),
  };
}

/** 解析导入文本：优先使用已解码 `rawText`，否则按编码解码 Base64 字节。 */
function resolveImportText(input: {
  readonly rawText?: string | undefined;
  readonly contentBase64?: string | undefined;
  readonly encoding: 'auto' | 'utf-8' | 'gb18030';
}): string {
  if (input.rawText !== undefined && input.rawText.trim().length > 0) {
    const text = input.rawText.replace(/^\uFEFF/, '');
    if (Buffer.byteLength(text, 'utf8') > MAX_REFERENCE_TEXT_BYTES) {
      throw importInvalid('导入文本超过 4 MB 上限，请拆分后分批导入。');
    }
    return text;
  }
  if (input.contentBase64 !== undefined && input.contentBase64.trim().length > 0) {
    return decodeUploadedText(input.contentBase64, input.encoding);
  }
  throw importInvalid('导入内容为空：请提供 rawText 或 contentBase64。');
}

/** 组装新建参考书入参（章节字数由仓储用统一口径重算）。 */
function buildCreateInput(
  book: {
    readonly title: string;
    readonly author: string;
    readonly platform: CreateReferenceBookRecordInput['platform'];
    readonly genre: string;
    readonly tags: readonly string[];
    readonly synopsis: string;
  },
  sourceType: CreateReferenceBookRecordInput['sourceType'],
  chapters: readonly { readonly title: string; readonly contentText: string }[],
): CreateReferenceBookRecordInput {
  return {
    title: book.title,
    author: book.author,
    platform: book.platform,
    genre: book.genre,
    tags: book.tags,
    synopsis: book.synopsis,
    sourceType,
    metrics: {},
    chapters,
  };
}

/** 解析并校验拆书样章选择（缺省取前 N 章，显式索引必须真实存在）。 */
function selectDeconstructChapters(
  metas: readonly ReferenceChapterMetaRecord[],
  chapterIndices: readonly number[] | undefined,
): ReferenceChapterMetaRecord[] {
  if (chapterIndices === undefined || chapterIndices.length === 0) {
    return metas.slice(0, DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS);
  }

  const byIndex = new Map(metas.map((meta) => [meta.chapterIndex, meta]));
  const missing = chapterIndices.filter((index) => !byIndex.has(index));
  if (missing.length > 0) {
    throw new ApiError(
      API_ERROR_CODES.VALIDATION_ERROR,
      `章节索引不存在：${missing.join('、')}，请刷新参考书目录后重试。`,
      {
        details: missing.map((index) => ({
          path: 'chapterIndices',
          message: `chapterIndex ${index} 不存在`,
        })),
      },
    );
  }

  return chapterIndices
    .map((index) => byIndex.get(index))
    .filter((meta): meta is ReferenceChapterMetaRecord => meta !== undefined)
    .sort((a, b) => a.chapterIndex - b.chapterIndex);
}

/** 组装拆书 blueprint 标题（超长安全截断到契约上限）。 */
function resolveBlueprintTitle(book: ReferenceBookRecord, override: string | undefined): string {
  const raw = override?.trim() || `${book.title}${BLUEPRINT_TITLE_SUFFIX}`;
  return raw.slice(0, REFERENCE_TITLE_MAX_LENGTH);
}

export function registerLibraryRoutes(app: FastifyInstance, deps: ServerDependencies): void {
  const libraryBase = '/api/v1/library';
  const booksBase = '/api/v1/books';

  /* ------------------------------------------------------------------ */
  /*                          参考书库列表 / 新建                         */
  /* ------------------------------------------------------------------ */

  app.get(`${libraryBase}/books`, async (request) => {
    const query = parseOrThrow(referenceBookListQuerySchema, request.query ?? {});
    const page = await deps.referenceLibrary.listBooks(query);

    return referenceBookListResponseSchema.parse({
      items: page.items.map(toReferenceBookSummaryDto),
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.post(`${libraryBase}/books`, async (request, reply) => {
    const input = parseOrThrow(createReferenceBookSchema, request.body);

    const created = await deps.referenceLibrary.createBook(
      buildCreateInput(
        input,
        input.sourceType,
        input.chapters.map((chapter) => ({
          title: chapter.title,
          contentText: chapter.contentText,
        })),
      ),
    );

    const detail = await loadBookDetail(deps, created);
    return reply.status(201).send(referenceBookDetailSchema.parse(detail));
  });

  /* ------------------------------------------------------------------ */
  /*                              素材导入                               */
  /* ------------------------------------------------------------------ */

  app.post(
    `${libraryBase}/books/import-text`,
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const input = parseOrThrow(importReferenceTextSchema, request.body);
      const text = resolveImportText(input);
      const chapters = splitReferenceTextChapters(text);
      if (chapters.length === 0) {
        throw importInvalid('未从导入内容中解析出任何正文章节，请检查文件是否为空。');
      }

      const created = await deps.referenceLibrary.createBook(
        buildCreateInput(
          input,
          'text_import',
          chapters.map((chapter) => ({
            title: chapter.title,
            contentText: chapter.contentText,
          })),
        ),
      );

      const detail = await loadBookDetail(deps, created);
      return reply.status(201).send(referenceBookDetailSchema.parse(detail));
    },
  );

  app.post(
    `${libraryBase}/books/import-epub`,
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const input = parseOrThrow(importReferenceEpubSchema, request.body);
      const bytes = decodeBase64Bytes(input.fileBase64);
      const parsed = parseEpubBuffer(bytes);

      const title =
        input.title?.trim() || parsed.title.trim() || '未命名 EPUB 参考书';
      const author = input.author.trim() || parsed.author.trim();

      const created = await deps.referenceLibrary.createBook(
        buildCreateInput(
          {
            title: title.slice(0, REFERENCE_TITLE_MAX_LENGTH),
            author: author.slice(0, 120),
            platform: input.platform,
            genre: input.genre,
            tags: input.tags,
            synopsis: input.synopsis,
          },
          'epub_import',
          parsed.chapters.map((chapter) => ({
            title: chapter.title,
            contentText: chapter.contentText,
          })),
        ),
      );

      const detail = await loadBookDetail(deps, created);
      return reply.status(201).send(referenceBookDetailSchema.parse(detail));
    },
  );

  app.post(
    `${libraryBase}/books/import-catalog`,
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const input = parseOrThrow(
        importReferenceCatalogSchema,
        applyCatalogDefaultPlatform(request.body),
      );

      let items: ImportReferenceCatalogItem[];
      if (input.format === 'json') {
        items = input.items ?? [];
      } else {
        const parsed = parseReferenceCatalogCsv(input.csvText ?? '', input.defaultPlatform);
        if (!parsed.ok) {
          throw importInvalid(parsed.error);
        }
        items = parsed.items;
      }

      if (items.length === 0) {
        throw importInvalid('书单中没有可导入的有效条目。');
      }

      const created = await deps.referenceLibrary.createCatalogBooks(
        items.map((item) => ({
          title: item.title,
          author: item.author,
          platform: item.platform,
          genre: item.genre,
          tags: [...item.tags],
          synopsis: item.synopsis,
          metrics: toCatalogMetrics(item),
        })),
      );

      const summaries: ReferenceBookSummary[] = created.map(toReferenceBookSummaryDto);
      return reply.status(201).send(
        importReferenceCatalogResponseSchema.parse({
          importedCount: summaries.length,
          items: summaries,
        }),
      );
    },
  );

  /* ------------------------------------------------------------------ */
  /*                          参考书详情 / 单章                           */
  /* ------------------------------------------------------------------ */

  app.get(`${libraryBase}/books/:refBookId`, async (request) => {
    const refBookId = parseIdParam(request.params, 'refBookId');
    const book = await requireReferenceBook(deps, refBookId);
    const detail = await loadBookDetail(deps, book);
    return referenceBookDetailSchema.parse(detail);
  });

  app.get(`${libraryBase}/books/:refBookId/chapters/:chapterId`, async (request) => {
    const refBookId = parseIdParam(request.params, 'refBookId');
    const chapterId = parseIdParam(request.params, 'chapterId');

    await requireReferenceBook(deps, refBookId);
    const chapter = await deps.referenceLibrary.findChapter(refBookId, chapterId);
    if (!chapter) {
      throw referenceChapterNotFound();
    }
    return referenceChapterDetailSchema.parse(toReferenceChapterDetailDto(chapter));
  });

  app.delete(`${libraryBase}/books/:refBookId`, async (request, reply) => {
    const refBookId = parseIdParam(request.params, 'refBookId');
    const deleted = await deps.referenceLibrary.deleteBook(refBookId);
    if (!deleted) {
      throw referenceBookNotFound();
    }
    return reply.status(204).send();
  });

  /* ------------------------------------------------------------------ */
  /*                              AI 拆书                                */
  /* ------------------------------------------------------------------ */

  app.post(`${libraryBase}/books/:refBookId/deconstruct`, async (request, reply) => {
    const refBookId = parseIdParam(request.params, 'refBookId');
    const book = await requireReferenceBook(deps, refBookId);
    const input = parseOrThrow(deconstructReferenceBookSchema, request.body ?? {});

    const metas = await deps.referenceLibrary.listChapters(book.id);
    const selectedMetas = selectDeconstructChapters(metas, input.chapterIndices);

    const chapters: DeconstructChapterInput[] = [];
    for (const meta of selectedMetas) {
      const full = await deps.referenceLibrary.findChapter(book.id, meta.id);
      if (!full) {
        continue;
      }
      chapters.push({
        chapterIndex: full.chapterIndex,
        title: full.title,
        contentText: full.contentText,
      });
    }

    // 角色解析先于上游调用：未绑定 / 停用 / 解密失败一律在落库前拒绝。
    const role = input.role ?? 'showrunner';
    const resolved = await resolveRoleModel(deps, role);

    let result: Awaited<ReturnType<typeof deconstructReferenceBook>>;
    try {
      result = await deconstructReferenceBook(deps.gateway, {
        book: {
          title: book.title,
          author: book.author,
          platform: book.platform,
          genre: book.genre,
          tags: book.tags,
          synopsis: book.synopsis,
          metrics: book.metrics,
        },
        chapters,
        role,
        config: resolved.config,
        ...(input.focusNote === undefined ? {} : { focusNote: input.focusNote }),
        temperature: resolved.temperature,
        maxOutputTokens: resolved.maxTokens,
      });
    } catch (error) {
      throw toGatewayApiError(error, [resolved.config.apiKey]);
    }

    const blueprint = await deps.referenceLibrary.createBlueprint({
      referenceBookId: book.id,
      title: resolveBlueprintTitle(book, input.title),
      platformFlavor: book.platform,
      genre: book.genre,
      summary: result.summary,
      blueprint: result.blueprint,
      analyzedChapters: result.analyzedChapters,
      modelRef: result.modelRef,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      estimatedCostUsd: result.estimatedCostUsd,
    });

    return reply.status(201).send(referenceBlueprintDtoSchema.parse(toReferenceBlueprintDto(blueprint)));
  });

  /* ------------------------------------------------------------------ */
  /*                            拆书蓝图库                               */
  /* ------------------------------------------------------------------ */

  app.get(`${libraryBase}/blueprints`, async (request) => {
    const query = parseOrThrow(referenceBlueprintListQuerySchema, request.query ?? {});
    const page = await deps.referenceLibrary.listBlueprints(query);

    return referenceBlueprintListResponseSchema.parse({
      items: page.items.map(toReferenceBlueprintDto),
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.get(`${libraryBase}/blueprints/:blueprintId`, async (request) => {
    const blueprintId = parseIdParam(request.params, 'blueprintId');
    const blueprint = await requireBlueprint(deps, blueprintId);
    return referenceBlueprintDtoSchema.parse(toReferenceBlueprintDto(blueprint));
  });

  app.patch(`${libraryBase}/blueprints/:blueprintId`, async (request) => {
    const blueprintId = parseIdParam(request.params, 'blueprintId');
    const input = parseOrThrow(updateReferenceBlueprintSchema, request.body ?? {});

    await requireBlueprint(deps, blueprintId);
    const updated = await deps.referenceLibrary.updateBlueprint(blueprintId, input);
    if (!updated) {
      throw referenceBlueprintNotFound();
    }
    return referenceBlueprintDtoSchema.parse(toReferenceBlueprintDto(updated));
  });

  app.delete(`${libraryBase}/blueprints/:blueprintId`, async (request, reply) => {
    const blueprintId = parseIdParam(request.params, 'blueprintId');
    const deleted = await deps.referenceLibrary.deleteBlueprint(blueprintId);
    if (!deleted) {
      throw referenceBlueprintNotFound();
    }
    return reply.status(204).send();
  });

  /* ------------------------------------------------------------------ */
  /*                        作品 ↔ 拆书蓝图绑定                          */
  /* ------------------------------------------------------------------ */

  app.get(`${booksBase}/:bookId/reference-blueprint`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    await requireActiveBookAggregate(deps, bookId);

    const blueprint = await deps.referenceLibrary.findBoundBlueprintByBookId(bookId);
    const body: BookReferenceBindingResponse = {
      bookId,
      blueprint: blueprint ? toReferenceBlueprintDto(blueprint) : null,
    };
    return bookReferenceBindingResponseSchema.parse(body);
  });

  app.put(`${booksBase}/:bookId/reference-blueprint`, async (request) => {
    const bookId = parseIdParam(request.params, 'bookId');
    const input = parseOrThrow(updateBookReferenceBindingSchema, request.body ?? {});
    await requireActiveBookAggregate(deps, bookId);

    if (input.blueprintId === null) {
      await deps.referenceLibrary.deleteBinding(bookId);
    } else {
      const blueprint = await requireBlueprint(deps, input.blueprintId);
      await deps.referenceLibrary.upsertBinding(bookId, blueprint.id);
    }

    const bound = await deps.referenceLibrary.findBoundBlueprintByBookId(bookId);
    const body: BookReferenceBindingResponse = {
      bookId,
      blueprint: bound ? toReferenceBlueprintDto(bound) : null,
    };
    return bookReferenceBindingResponseSchema.parse(body);
  });
}
