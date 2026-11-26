import type {
  AiContextPreviewResponse,
  ApiError,
  BookDto,
  BookReferenceBindingResponse,
  ImportReferenceCatalogResponse,
  ReferenceBlueprintDto,
  ReferenceBlueprintListResponse,
  ReferenceBookDetail,
  ReferenceBookListResponse,
  ReferenceChapterDetail,
  UsageLogsResponse,
} from '@fanxiaoshuo/shared';
import { ModelGateway } from '@fanxiaoshuo/agents';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInMemoryStore,
  createTestServer,
  type InMemoryStore,
  type TestServerContext,
} from './helpers/in-memory.js';
import { bindRole, seedProviderAndModel } from './helpers/ai-fixtures.js';
import { createBook, createChapter } from './helpers/book-fixtures.js';
import { createEpubBuffer } from './helpers/epub-fixtures.js';

/* -------------------------------------------------------------------------- */
/*                                  Mock 模型                                  */
/* -------------------------------------------------------------------------- */

function mockUsage() {
  return {
    inputTokens: { total: 1200, noCache: 1200, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 600, text: 600, reasoning: 0 },
  };
}

/** 合法的拆书结构化产出（满足 `referenceBlueprintDataSchema`）。 */
const DECONSTRUCT_OUTPUT = {
  summary: '快节奏复仇爽文：三章内完成轻视、压制、反打与升级闭环，章末必有钩子。',
  blueprint: {
    goldenThreeChapters: {
      openingHook: '开篇 300 字内以当众废柴判定制造身份落差。',
      chapter1Goal: '交代主角被低估的处境并抛出退婚悬念。',
      chapter2Goal: '加压：对手当众羞辱，主角首次露出底牌。',
      chapter3Goal: '完成第一次反打闭环并埋下更高层敌人。',
      pacingCurve: '压抑 → 加压 → 爆发 → 更大悬念，情绪张力逐章抬升。',
    },
    styleDna: {
      pov: '第三人称限知视角',
      sentenceRhythm: '短句为主，动作与对话交替推进',
      dialogueRatio: '对话约 40%，以短句交锋制造压迫感',
      emotionalTone: '前两章压抑，第三章转向爆发式爽感',
      signatureTechniques: ['章末悬念', '对比反打'],
      forbiddenCliches: ['命运的安排', '深不可测的双眼'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级',
      hookDensity: '每章 2–3 个钩子，章首与章末各一个',
      payoffStyle: '每两章兑现一次小爽点，每三章兑现一次大的身份反转',
      cliffhangerFormula: '危机逼近 + 身份/底牌悬念',
    },
    characterArchetypes: [
      {
        roleType: '被低估的少年',
        traits: '冷静克制，擅长隐藏真实实力',
        dynamicWithProtagonist: '镜像对手，推动主角不断升级',
      },
    ],
    promptDirective: '采用短句节奏，每章末留钩子，禁止照搬原著人名、专有名词与具体桥段。',
  },
} as const;

function createDeconstructModel(onPrompt?: (prompt: string) => void): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'mock-provider',
    modelId: 'mock-model',
    doGenerate: async (options) => {
      onPrompt?.(JSON.stringify(options.prompt));
      return {
        content: [{ type: 'text', text: JSON.stringify(DECONSTRUCT_OUTPUT) }],
        finishReason: { unified: 'stop', raw: 'stop' } as const,
        usage: mockUsage(),
        warnings: [],
      };
    },
  });
}

/* -------------------------------------------------------------------------- */
/*                                 测试脚手架                                  */
/* -------------------------------------------------------------------------- */

interface LibraryContext {
  readonly context: TestServerContext;
  readonly store: InMemoryStore;
}

/** 每个用例独立的服务端实例（内存仓储 + Mock 模型 + 真实用量落盘）。 */
async function createLibraryContext(
  model: MockLanguageModelV4 = createDeconstructModel(),
): Promise<LibraryContext> {
  const store = createInMemoryStore();
  const gateway = new ModelGateway({
    createLanguageModel: () => model,
    usageLogger: async (record) => {
      await store.usageLogs.insert(record);
    },
  });
  const context = await createTestServer({ store, gateway });
  return { context, store };
}

let active: TestServerContext['app'] | null = null;

afterEach(async () => {
  if (active) {
    await active.close();
    active = null;
  }
});

/** 手工新建参考书（返回 201 详情）。 */
async function createReferenceBook(
  context: TestServerContext,
  payload: Record<string, unknown> = {},
): Promise<ReferenceBookDetail> {
  const response = await context.app.inject({
    method: 'POST',
    url: '/api/v1/library/books',
    payload: {
      title: '剑起长安',
      author: '风起客',
      platform: 'fanqie',
      genre: '仙侠',
      tags: ['复仇', '宗门'],
      chapters: [
        { title: '第一章 风起', contentText: '少年负剑出长安，心向远方。'.repeat(3) },
        { title: '第二章 雨落', contentText: '长安城外雨声急，他握紧了剑柄。'.repeat(3) },
      ],
      ...payload,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<ReferenceBookDetail>();
}

/** 发起 AI 拆书（返回 201 蓝图 DTO）。 */
async function deconstructBook(
  context: TestServerContext,
  referenceBookId: string,
  payload: Record<string, unknown> = {},
): Promise<ReferenceBlueprintDto> {
  const response = await context.app.inject({
    method: 'POST',
    url: `/api/v1/library/books/${referenceBookId}/deconstruct`,
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<ReferenceBlueprintDto>();
}

/** 绑定 showrunner 角色到 Mock 模型。 */
async function seedWriterRole(context: TestServerContext): Promise<string> {
  const seeded = await seedProviderAndModel(context);
  await bindRole(context, 'showrunner', seeded.modelId);
  return seeded.modelRef;
}

/* -------------------------------------------------------------------------- */
/*                              导入与智能拆章                                 */
/* -------------------------------------------------------------------------- */

describe('参考书库导入（TXT / EPUB / 书单）', () => {
  it('导入 GB18030 TXT 自动解码并按中文章节切分', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const gb18030Hex =
      'b5dad2bbd5c220b7e7c6f00ac9d9c4eab8babda3b3f6b3a4b0b2a1a30ab5dab6fed5c220d3eac2e40ab3a4b0b2b3c7cde2d3eac9f9bcb1a1a3';
    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-text',
      payload: {
        title: '风起长安',
        author: '风起客',
        platform: 'fanqie',
        genre: '仙侠',
        tags: ['复仇'],
        contentBase64: Buffer.from(gb18030Hex, 'hex').toString('base64'),
        encoding: 'auto',
      },
    });

    expect(response.statusCode).toBe(201);
    const detail = response.json<ReferenceBookDetail>();
    expect(detail.sourceType).toBe('text_import');
    expect(detail.chapterCount).toBe(2);
    expect(detail.totalWordCount).toBeGreaterThan(0);
    expect(detail.chapters.map((chapter) => chapter.title)).toEqual([
      '第一章 风起',
      '第二章 雨落',
    ]);
    expect(detail.hasBlueprint).toBe(false);

    // 前端直接粘贴 `rawText` 同样走智能拆章。
    const pasted = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-text',
      payload: {
        title: '雪落长安',
        rawText: '第一章 启程\n少年踏雪而行。\n\n第二章 风雪\n风雪夜归人。',
      },
    });
    expect(pasted.statusCode).toBe(201);
    expect(pasted.json<ReferenceBookDetail>().chapters).toHaveLength(2);

    // 合法 Base64 但解码后为空白文本 → REFERENCE_IMPORT_INVALID
    const empty = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-text',
      payload: {
        title: '空白书',
        contentBase64: Buffer.from('   \n   ', 'utf8').toString('base64'),
        encoding: 'utf-8',
      },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json<ApiError>().code).toBe('REFERENCE_IMPORT_INVALID');
  });

  it('导入标准 EPUB（Deflate）提取元信息与正文；损坏包返回 400', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const epub = createEpubBuffer({
      title: '长安夜行',
      author: '夜行客',
      compress: true,
      chapters: [
        { title: '第一章 夜行', paragraphs: ['长安夜色如墨。', '他提剑走入雨幕。'] },
        { title: '第二章 追踪', paragraphs: ['脚步声在巷尾停住。'] },
      ],
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-epub',
      payload: {
        fileBase64: epub.toString('base64'),
        platform: 'qidian',
        genre: '悬疑',
      },
    });

    expect(response.statusCode).toBe(201);
    const detail = response.json<ReferenceBookDetail>();
    expect(detail.title).toBe('长安夜行');
    expect(detail.author).toBe('夜行客');
    expect(detail.platform).toBe('qidian');
    expect(detail.sourceType).toBe('epub_import');
    expect(detail.chapters).toHaveLength(2);
    expect(detail.chapters[0]?.title).toBe('第一章 夜行');

    const broken = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-epub',
      payload: { fileBase64: Buffer.from('not a zip file').toString('base64') },
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json<ApiError>().code).toBe('REFERENCE_IMPORT_INVALID');
  });

  it('批量导入市场书单 CSV / JSON，并按平台与关键字筛选', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const csvText = [
      '书名,作者,平台,题材,标签,简介,字数,评分,热度,状态,备注',
      '"少年,负剑",风起客,番茄,仙侠,"复仇,宗门",少年负剑出长安,120万,9.2,收藏 12 万,连载中,重点观察',
      '深宫谋,云娘,起点,古言,宫斗,深宫权谋,80万,8.8,收藏 5 万,已完结,备选',
    ].join('\n');

    const csv = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-catalog',
      payload: { format: 'csv', csvText },
    });
    expect(csv.statusCode).toBe(201);
    const csvBody = csv.json<ImportReferenceCatalogResponse>();
    expect(csvBody.importedCount).toBe(2);
    expect(csvBody.items.map((item) => item.platform)).toEqual(['fanqie', 'qidian']);
    expect(csvBody.items[0]?.title).toBe('少年,负剑');
    expect(csvBody.items[0]?.metrics.wordCountHint).toBe(1_200_000);
    expect(csvBody.items[0]?.tags).toEqual(['复仇', '宗门']);

    const json = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-catalog',
      payload: {
        format: 'json',
        defaultPlatform: 'jjwxc',
        items: [
          { title: '深宫谋外传', genre: '古言', tags: ['宫斗'] },
          { title: '星海归途', platform: 'zongheng', genre: '科幻' },
        ],
      },
    });
    expect(json.statusCode).toBe(201);
    const jsonBody = json.json<ImportReferenceCatalogResponse>();
    expect(jsonBody.importedCount).toBe(2);
    // 未显式标注平台的条目使用请求级 defaultPlatform。
    expect(jsonBody.items[0]?.platform).toBe('jjwxc');
    expect(jsonBody.items[1]?.platform).toBe('zongheng');

    const filtered = await context.app.inject({
      method: 'GET',
      url: '/api/v1/library/books?platform=jjwxc&q=深宫',
    });
    expect(filtered.statusCode).toBe(200);
    const listBody = filtered.json<ReferenceBookListResponse>();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.title).toBe('深宫谋外传');

    const invalidCsv = await context.app.inject({
      method: 'POST',
      url: '/api/v1/library/books/import-catalog',
      payload: { format: 'csv', csvText: '作者,平台\n风起客,番茄' },
    });
    expect(invalidCsv.statusCode).toBe(400);
    expect(invalidCsv.json<ApiError>().code).toBe('REFERENCE_IMPORT_INVALID');
  });
});

/* -------------------------------------------------------------------------- */
/*                          检索 / 阅读 / 清理                                 */
/* -------------------------------------------------------------------------- */

describe('参考书库检索、单章阅读与删除', () => {
  it('手工新建参考书，支持分页筛选、详情目录与单章按需阅读', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const first = await createReferenceBook(context, { platform: 'qidian' });
    const second = await createReferenceBook(context, {
      title: '雪落长安',
      platform: 'fanqie',
      genre: '古言',
    });

    const list = await context.app.inject({
      method: 'GET',
      url: '/api/v1/library/books?platform=qidian&q=剑&hasBlueprint=false&page=1&pageSize=10',
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json<ReferenceBookListResponse>();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.id).toBe(first.id);

    const detailResponse = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${first.id}`,
    });
    expect(detailResponse.statusCode).toBe(200);
    const detail = detailResponse.json<ReferenceBookDetail>();
    expect(detail.chapters).toHaveLength(2);
    expect(detail.blueprints).toHaveLength(0);
    expect(detail.chapterCount).toBe(2);
    expect(detail.totalWordCount).toBeGreaterThan(0);
    // 目录不携带正文，正文只在单章接口按需返回。
    expect(Object.hasOwn(detail.chapters[0] ?? {}, 'contentText')).toBe(false);

    const chapterResponse = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${first.id}/chapters/${first.chapters[0]?.id}`,
    });
    expect(chapterResponse.statusCode).toBe(200);
    const chapter = chapterResponse.json<ReferenceChapterDetail>();
    expect(chapter.contentText).toContain('少年负剑出长安');

    // 跨书访问同一章节必须 404，防止越权读取。
    const crossBook = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${second.id}/chapters/${first.chapters[0]?.id}`,
    });
    expect(crossBook.statusCode).toBe(404);
    expect(crossBook.json<ApiError>().code).toBe('REFERENCE_CHAPTER_NOT_FOUND');

    const missingBook = await context.app.inject({
      method: 'GET',
      url: '/api/v1/library/books/11111111-1111-4111-8111-111111111111',
    });
    expect(missingBook.statusCode).toBe(404);
    expect(missingBook.json<ApiError>().code).toBe('REFERENCE_BOOK_NOT_FOUND');
  });
});

/* -------------------------------------------------------------------------- */
/*                           AI 拆书与蓝图库                                   */
/* -------------------------------------------------------------------------- */

describe('AI 拆书、蓝图编辑与独立清理', () => {
  it('未绑定角色返回 409；绑定后拆书落盘 book-deconstruct 用量并可编辑删除', async () => {
    const prompts: string[] = [];
    const { context, store } = await createLibraryContext(
      createDeconstructModel((prompt) => prompts.push(prompt)),
    );
    active = context.app;

    const referenceBook = await createReferenceBook(context);

    // 1. 角色未绑定：必须在调用上游之前拒绝。
    const unbound = await context.app.inject({
      method: 'POST',
      url: `/api/v1/library/books/${referenceBook.id}/deconstruct`,
      payload: { chapterIndices: [0, 1] },
    });
    expect(unbound.statusCode).toBe(409);
    expect(unbound.json<ApiError>().code).toBe('AGENT_ROLE_UNBOUND');

    // 2. 绑定 showrunner 后拆书成功。
    const modelRef = await seedWriterRole(context);
    const blueprint = await deconstructBook(context, referenceBook.id, {
      chapterIndices: [0, 1],
      focusNote: '重点分析章末钩子',
    });

    expect(blueprint.referenceBookId).toBe(referenceBook.id);
    expect(blueprint.title).toBe('剑起长安 · 拆书蓝图');
    expect(blueprint.platformFlavor).toBe('fanqie');
    expect(blueprint.analyzedChapters).toBe(2);
    expect(blueprint.modelRef).toBe(modelRef);
    expect(blueprint.inputTokens).toBeGreaterThan(0);
    expect(blueprint.outputTokens).toBeGreaterThan(0);
    expect(blueprint.blueprint.styleDna.forbiddenCliches.length).toBeGreaterThan(0);
    expect(prompts.join('\n')).toContain('重点分析章末钩子');

    // 用量审计：scene = book-deconstruct。
    const logsResponse = await context.app.inject({
      method: 'GET',
      url: '/api/v1/usage-logs?scene=book-deconstruct',
    });
    expect(logsResponse.statusCode).toBe(200);
    const logs = logsResponse.json<UsageLogsResponse>();
    expect(logs.items).toHaveLength(1);
    expect(logs.items[0]?.scene).toBe('book-deconstruct');
    expect(logs.items[0]?.status).toBe('success');
    expect(logs.items[0]?.role).toBe('showrunner');
    expect(store.state.logs.filter((log) => log.scene === 'book-deconstruct')).toHaveLength(1);

    // 原参考书 hasBlueprint 已自动置 true。
    const detail = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${referenceBook.id}`,
    });
    const detailBody = detail.json<ReferenceBookDetail>();
    expect(detailBody.hasBlueprint).toBe(true);
    expect(detailBody.blueprints).toHaveLength(1);

    // 3. 蓝图库列表 / 详情 / 人工精调。
    const list = await context.app.inject({
      method: 'GET',
      url: '/api/v1/library/blueprints?platformFlavor=fanqie&q=拆书',
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json<ReferenceBlueprintListResponse>();
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.id).toBe(blueprint.id);

    const detailResponse = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
    });
    expect(detailResponse.statusCode).toBe(200);
    expect(detailResponse.json<ReferenceBlueprintDto>().id).toBe(blueprint.id);

    const patched = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
      payload: { title: '剑起长安 · 精调蓝图', summary: '人工精调后的拆书摘要。' },
    });
    expect(patched.statusCode).toBe(200);
    const patchedBody = patched.json<ReferenceBlueprintDto>();
    expect(patchedBody.title).toBe('剑起长安 · 精调蓝图');
    expect(patchedBody.summary).toBe('人工精调后的拆书摘要。');

    // 4. 删除蓝图后绑定清理，原参考书 hasBlueprint 重算为 false。
    const deleted = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
    });
    expect(deleted.statusCode).toBe(204);

    const missing = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ApiError>().code).toBe('REFERENCE_BLUEPRINT_NOT_FOUND');

    const afterDelete = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${referenceBook.id}`,
    });
    expect(afterDelete.json<ReferenceBookDetail>().hasBlueprint).toBe(false);

    // 非法章节索引 → 400（在调用上游之前拒绝）。
    const invalidIndex = await context.app.inject({
      method: 'POST',
      url: `/api/v1/library/books/${referenceBook.id}/deconstruct`,
      payload: { chapterIndices: [9] },
    });
    expect(invalidIndex.statusCode).toBe(400);
    expect(invalidIndex.json<ApiError>().code).toBe('VALIDATION_ERROR');
  });

  it('删除参考书保留拆书蓝图（referenceBookId 置 null）并可继续编辑', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const referenceBook = await createReferenceBook(context);
    await seedWriterRole(context);
    const blueprint = await deconstructBook(context, referenceBook.id, { chapterIndices: [0] });

    const removed = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/library/books/${referenceBook.id}`,
    });
    expect(removed.statusCode).toBe(204);

    const bookGone = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/books/${referenceBook.id}`,
    });
    expect(bookGone.statusCode).toBe(404);

    const blueprintStillThere = await context.app.inject({
      method: 'GET',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
    });
    expect(blueprintStillThere.statusCode).toBe(200);
    expect(blueprintStillThere.json<ReferenceBlueprintDto>().referenceBookId).toBeNull();

    const patched = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
      payload: { summary: '原书已删除，蓝图独立留存并继续复用。' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json<ReferenceBlueprintDto>().summary).toContain('独立留存');

    const deleteAgain = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/library/books/${referenceBook.id}`,
    });
    expect(deleteAgain.statusCode).toBe(404);
    expect(deleteAgain.json<ApiError>().code).toBe('REFERENCE_BOOK_NOT_FOUND');
  });
});

/* -------------------------------------------------------------------------- */
/*                     作品绑定蓝图与章内 AI 上下文注入                         */
/* -------------------------------------------------------------------------- */

describe('作品绑定拆书蓝图并注入章内 AI 上下文', () => {
  it('绑定后 context-preview 出现 reference-blueprint 分段，解绑/删蓝图后恢复干净上下文', async () => {
    const { context } = await createLibraryContext();
    active = context.app;

    const referenceBook = await createReferenceBook(context);
    await seedWriterRole(context);
    const blueprint = await deconstructBook(context, referenceBook.id, { chapterIndices: [0, 1] });

    const book: BookDto = await createBook(context.app, {
      title: '长夜行舟',
      genre: '仙侠',
    });
    const chapter = await createChapter(context.app, book.id, { title: '第一章 启程' });

    // 未绑定时返回 null。
    const initial = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json<BookReferenceBindingResponse>().blueprint).toBeNull();

    // 绑定蓝图。
    const bound = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
      payload: { blueprintId: blueprint.id },
    });
    expect(bound.statusCode).toBe(200);
    const boundBody = bound.json<BookReferenceBindingResponse>();
    expect(boundBody.bookId).toBe(book.id);
    expect(boundBody.blueprint?.id).toBe(blueprint.id);

    const previewResponse = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapter.id}/ai/context-preview`,
      payload: { action: 'continue' },
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<AiContextPreviewResponse>();
    const keys = preview.sections.map((section) => section.key);
    expect(keys).toContain('reference-blueprint');
    // 分段顺序：book-outline → reference-blueprint → knowledge-cards。
    expect(keys.indexOf('reference-blueprint')).toBeGreaterThan(keys.indexOf('book-outline'));
    if (keys.includes('knowledge-cards')) {
      expect(keys.indexOf('reference-blueprint')).toBeLessThan(keys.indexOf('knowledge-cards'));
    }

    const blueprintSection = preview.sections.find(
      (section) => section.key === 'reference-blueprint',
    );
    expect(blueprintSection?.label).toBe('参考拆书蓝图');
    expect(blueprintSection?.preview).toContain('原创性硬性护栏');
    expect(blueprintSection?.preview).toContain('风格执行指令');
    expect(blueprintSection?.preview).toContain('短句节奏');

    // 解绑后上下文恢复干净。
    const unbound = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
      payload: { blueprintId: null },
    });
    expect(unbound.statusCode).toBe(200);
    expect(unbound.json<BookReferenceBindingResponse>().blueprint).toBeNull();

    const cleanPreview = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapter.id}/ai/context-preview`,
      payload: { action: 'continue' },
    });
    expect(cleanPreview.statusCode).toBe(200);
    expect(
      cleanPreview.json<AiContextPreviewResponse>().sections.map((section) => section.key),
    ).not.toContain('reference-blueprint');

    // 重新绑定后直接删除蓝图：级联清理绑定，上下文再次恢复干净且不抛 404。
    await context.app.inject({
      method: 'PUT',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
      payload: { blueprintId: blueprint.id },
    });
    const deleteBlueprint = await context.app.inject({
      method: 'DELETE',
      url: `/api/v1/library/blueprints/${blueprint.id}`,
    });
    expect(deleteBlueprint.statusCode).toBe(204);

    const afterCascade = await context.app.inject({
      method: 'GET',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
    });
    expect(afterCascade.statusCode).toBe(200);
    expect(afterCascade.json<BookReferenceBindingResponse>().blueprint).toBeNull();

    const afterCascadePreview = await context.app.inject({
      method: 'POST',
      url: `/api/v1/chapters/${chapter.id}/ai/context-preview`,
      payload: { action: 'continue' },
    });
    expect(
      afterCascadePreview.json<AiContextPreviewResponse>().sections.map((section) => section.key),
    ).not.toContain('reference-blueprint');

    // 绑定不存在的蓝图为 404；不存在的作品为 404。
    const missingBlueprint = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/books/${book.id}/reference-blueprint`,
      payload: { blueprintId: '11111111-1111-4111-8111-111111111111' },
    });
    expect(missingBlueprint.statusCode).toBe(404);
    expect(missingBlueprint.json<ApiError>().code).toBe('REFERENCE_BLUEPRINT_NOT_FOUND');

    const missingBook = await context.app.inject({
      method: 'PUT',
      url: '/api/v1/books/11111111-1111-4111-8111-111111111111/reference-blueprint',
      payload: { blueprintId: null },
    });
    expect(missingBook.statusCode).toBe(404);
    expect(missingBook.json<ApiError>().code).toBe('BOOK_NOT_FOUND');
  });
});
