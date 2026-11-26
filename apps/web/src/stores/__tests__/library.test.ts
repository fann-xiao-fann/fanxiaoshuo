import {
  PAGINATION,
  type ReferenceBlueprintDto,
  type ReferenceBookDetail,
  type ReferenceBookSummary,
  type ReferenceChapterDetail,
  type ReferenceChapterSummary,
} from '@fanxiaoshuo/shared';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/library', () => ({
  libraryApi: {
    listBooks: vi.fn(),
    createBook: vi.fn(),
    importText: vi.fn(),
    importEpub: vi.fn(),
    importCatalog: vi.fn(),
    getBook: vi.fn(),
    getChapter: vi.fn(),
    deleteBook: vi.fn(),
    deconstructBook: vi.fn(),
    listBlueprints: vi.fn(),
    getBlueprint: vi.fn(),
    updateBlueprint: vi.fn(),
    deleteBlueprint: vi.fn(),
    getBookBinding: vi.fn(),
    setBookBinding: vi.fn(),
  },
}));

import { ApiClientError } from '@/api/errors';
import { libraryApi } from '@/api/library';
import { useLibraryStore } from '@/stores/library';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const BOOK_ID_2 = '11111111-2222-4222-8222-222222222222';
const CHAPTER_ID = '33333333-3333-4333-8333-333333333333';
const CHAPTER_ID_2 = '33333333-4444-4444-8444-444444444444';
const BLUEPRINT_ID = '55555555-5555-4555-8555-555555555555';
const BLUEPRINT_ID_2 = '55555555-6666-4666-8666-666666666666';
const NOW = '2024-05-01T10:00:00.000Z';

function makeBookSummary(overrides: Partial<ReferenceBookSummary> = {}): ReferenceBookSummary {
  return {
    id: BOOK_ID,
    title: '长夜灯河',
    author: '砚青',
    platform: 'fanqie',
    genre: '东方玄幻',
    tags: ['群像', '强钩子'],
    synopsis: '守夜人与灯河的故事。',
    sourceType: 'text_import',
    metrics: { wordCountHint: 1_200_000, rating: 8.6, heatScore: '收藏 12 万' },
    chapterCount: 2,
    totalWordCount: 6_200,
    hasBlueprint: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeChapterSummary(
  overrides: Partial<ReferenceChapterSummary> = {},
): ReferenceChapterSummary {
  return {
    id: CHAPTER_ID,
    referenceBookId: BOOK_ID,
    chapterIndex: 0,
    title: '第一章 风起',
    wordCount: 3_100,
    createdAt: NOW,
    ...overrides,
  };
}

function makeChapterDetail(): ReferenceChapterDetail {
  return {
    ...makeChapterSummary(),
    contentText: '风从灯河上吹过，守夜人抬起头。',
  };
}

function makeBlueprint(overrides: Partial<ReferenceBlueprintDto> = {}): ReferenceBlueprintDto {
  return {
    id: BLUEPRINT_ID,
    referenceBookId: BOOK_ID,
    title: '长夜灯河 · 风格拆解',
    platformFlavor: 'fanqie',
    genre: '东方玄幻',
    summary: '快节奏开篇 + 章末悬崖钩子。',
    blueprint: {
      goldenThreeChapters: {
        openingHook: '开场三句抛出灯河异象。',
        chapter1Goal: '交代守夜人身份与规则。',
        chapter2Goal: '首次压制与反打。',
        chapter3Goal: '首个闭环 + 更大的谜团。',
        pacingCurve: '紧 → 紧 → 松紧交替。',
      },
      styleDna: {
        pov: '第三人称限知',
        sentenceRhythm: '短句推进，三五句一个转折。',
        dialogueRatio: '对话约 40%，以短句交锋推进。',
        emotionalTone: '冷峻中带温度',
        signatureTechniques: ['感官特写', '留白式钩子'],
        forbiddenCliches: ['眼中精光一闪', '众人倒吸一口凉气'],
      },
      conflictPattern: {
        coreLoop: '轻视 → 压制 → 反打 → 升级',
        hookDensity: '每章 3 个钩子',
        payoffStyle: '两章一次小爽点',
        cliffhangerFormula: '揭示一半真相 + 抛出更大威胁',
      },
      characterArchetypes: [
        {
          roleType: '被低估的守夜人',
          traits: '沉稳、克制、底牌深藏',
          dynamicWithProtagonist: '互为镜像，互相成就',
        },
      ],
      promptDirective: '以短句推进，章末必须留悬崖钩子；严禁照搬原著桥段。',
    },
    analyzedChapters: 3,
    modelRef: 'mock-endpoint/gpt-4o-mini',
    inputTokens: 3_200,
    outputTokens: 1_100,
    estimatedCostUsd: 0.0021,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeBookDetail(overrides: Partial<ReferenceBookDetail> = {}): ReferenceBookDetail {
  return {
    ...makeBookSummary(),
    chapters: [makeChapterSummary(), makeChapterSummary({ id: CHAPTER_ID_2, chapterIndex: 1 })],
    blueprints: [],
    ...overrides,
  };
}

function mockBookList(items: ReferenceBookSummary[] = [makeBookSummary()], total = items.length): void {
  vi.mocked(libraryApi.listBooks).mockResolvedValue({
    items,
    total,
    page: PAGINATION.defaultPage,
    pageSize: PAGINATION.defaultPageSize,
  });
}

function mockBlueprintList(
  items: ReferenceBlueprintDto[] = [],
  total = items.length,
): void {
  vi.mocked(libraryApi.listBlueprints).mockResolvedValue({
    items,
    total,
    page: PAGINATION.defaultPage,
    pageSize: PAGINATION.defaultPageSize,
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  mockBookList();
  mockBlueprintList();
  vi.mocked(libraryApi.deleteBook).mockResolvedValue(undefined);
  vi.mocked(libraryApi.deleteBlueprint).mockResolvedValue(undefined);
  vi.mocked(libraryApi.getBook).mockResolvedValue(makeBookDetail());
  vi.mocked(libraryApi.getChapter).mockResolvedValue(makeChapterDetail());
});

describe('参考书库 Store', () => {
  it('加载书库列表并携带平台 / 关键字 / 已拆书筛选与分页参数', async () => {
    const store = useLibraryStore();
    mockBookList([makeBookSummary()], 42);

    await store.loadBooks();

    expect(store.books).toHaveLength(1);
    expect(store.totalBooks).toBe(42);
    expect(store.booksError).toBeNull();
    expect(store.totalBookPages).toBe(3);
    expect(store.isBooksEmpty).toBe(false);

    store.setPlatformFilter('fanqie');
    store.setQFilter('  灯河 ');
    store.setHasBlueprintFilter(true);
    await store.loadBooks();

    expect(libraryApi.listBooks).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: PAGINATION.defaultPageSize,
      platform: 'fanqie',
      q: '灯河',
      hasBlueprint: true,
    });
    expect(store.hasBookFilters).toBe(true);

    // 翻页：只带页码变化，筛选条件保持
    store.setQFilter('灯河');
    mockBookList([makeBookSummary()], 42);
    await store.goToBookPage(2);
    expect(libraryApi.listBooks).toHaveBeenLastCalledWith({
      page: 2,
      pageSize: PAGINATION.defaultPageSize,
      platform: 'fanqie',
      q: '灯河',
      hasBlueprint: true,
    });

    // 重置筛选后回到第 1 页
    store.resetBookFilters();
    expect(store.platformFilter).toBeNull();
    expect(store.hasBlueprintFilter).toBeNull();
    expect(store.bookPage).toBe(1);
  });

  it('四种导入通道各自写入列表并选中详情', async () => {
    const store = useLibraryStore();

    // 1. TXT / Markdown 文本导入
    vi.mocked(libraryApi.importText).mockResolvedValue(makeBookDetail());
    const textDetail = await store.importText({
      title: '长夜灯河',
      contentBase64: 'Y2h1YW5nd2Vu',
      encoding: 'auto',
    });
    expect(textDetail?.id).toBe(BOOK_ID);
    expect(store.activeBook?.id).toBe(BOOK_ID);
    expect(store.importing).toBe(false);
    expect(store.errorCode).toBeNull();

    // 2. EPUB 文件导入
    vi.mocked(libraryApi.importEpub).mockResolvedValue(
      makeBookDetail({ ...makeBookSummary({ id: BOOK_ID_2, title: '灯河纪年' }) }),
    );
    const epubDetail = await store.importEpub({ fileBase64: 'ZXB1Yg==' });
    expect(epubDetail?.title).toBe('灯河纪年');
    expect(store.books[0]?.id).toBe(BOOK_ID_2);
    expect(store.books).toHaveLength(2);

    // 3. 书单批量导入
    vi.mocked(libraryApi.importCatalog).mockResolvedValue({
      importedCount: 2,
      items: [
        makeBookSummary({ id: '99999999-1111-4111-8111-111111111111', title: '书单一' }),
        makeBookSummary({ id: '99999999-2222-4222-8222-222222222222', title: '书单二' }),
      ],
    });
    const catalog = await store.importCatalog({
      format: 'csv',
      csvText: '书名,平台\n书单一,番茄',
      defaultPlatform: 'fanqie',
    });
    expect(catalog?.importedCount).toBe(2);
    expect(store.books.slice(0, 2).map((book) => book.title)).toEqual(['书单一', '书单二']);

    // 4. 手工录入（可附带样章）
    vi.mocked(libraryApi.createBook).mockResolvedValue(
      makeBookDetail({ ...makeBookSummary({ id: '99999999-3333-4333-8333-333333333333', title: '手工整理' }) }),
    );
    const manual = await store.createBook({
      title: '手工整理',
      sourceType: 'manual_paste',
      chapters: [{ title: '第一章', contentText: '正文' }],
    });
    expect(manual?.title).toBe('手工整理');
    expect(store.activeBook?.title).toBe('手工整理');
    expect(store.error).toBeNull();
  });

  it('导入失败时收敛错误码与错误文案且不污染列表', async () => {
    const store = useLibraryStore();
    vi.mocked(libraryApi.importText).mockRejectedValue(
      new ApiClientError('上传内容不是有效的文本素材', {
        code: 'REFERENCE_IMPORT_INVALID',
        status: 400,
      }),
    );

    const detail = await store.importText({ title: '损坏文件', contentBase64: 'YmFk' });

    expect(detail).toBeNull();
    expect(store.errorCode).toBe('REFERENCE_IMPORT_INVALID');
    expect(store.error).toBe('上传内容不是有效的文本素材');
    expect(store.books).toHaveLength(0);
    expect(store.needsModelSetup).toBe(false);
    expect(store.importing).toBe(false);
  });

  it('按需读取单章正文，跨书错误自动收敛', async () => {
    const store = useLibraryStore();

    await store.loadBooks();
    await store.selectBook(BOOK_ID);

    expect(store.activeBook?.chapters).toHaveLength(2);
    expect(store.activeChapter).toBeNull();

    const chapter = await store.openChapter(CHAPTER_ID);
    expect(chapter?.contentText).toContain('守夜人');
    expect(libraryApi.getChapter).toHaveBeenCalledWith(BOOK_ID, CHAPTER_ID);
    expect(store.activeChapter?.id).toBe(CHAPTER_ID);

    store.closeChapter();
    expect(store.activeChapter).toBeNull();

    vi.mocked(libraryApi.getChapter).mockRejectedValue(
      new ApiClientError('样章不存在或不属于该参考书', {
        code: 'REFERENCE_CHAPTER_NOT_FOUND',
        status: 404,
      }),
    );
    const missing = await store.openChapter(CHAPTER_ID_2);
    expect(missing).toBeNull();
    expect(store.errorCode).toBe('REFERENCE_CHAPTER_NOT_FOUND');
  });

  it('AI 拆书成功后写入蓝图并同步已拆书状态', async () => {
    const store = useLibraryStore();
    await store.loadBooks();
    await store.selectBook(BOOK_ID);
    const blueprint = makeBlueprint();
    vi.mocked(libraryApi.deconstructBook).mockResolvedValue(blueprint);

    const created = await store.deconstructActiveBook({ chapterIndices: [0, 1], role: 'showrunner' });

    expect(created?.id).toBe(BLUEPRINT_ID);
    expect(libraryApi.deconstructBook).toHaveBeenCalledWith(BOOK_ID, {
      chapterIndices: [0, 1],
      role: 'showrunner',
    });
    expect(store.activeBook?.hasBlueprint).toBe(true);
    expect(store.activeBook?.blueprints).toHaveLength(1);
    expect(store.books[0]?.hasBlueprint).toBe(true);
    expect(store.blueprints[0]?.id).toBe(BLUEPRINT_ID);
    expect(store.totalBlueprints).toBe(1);
    expect(store.deconstructing).toBe(false);
  });

  it('AI 拆书命中 AGENT_ROLE_UNBOUND 时引导去模型配置', async () => {
    const store = useLibraryStore();
    await store.loadBooks();
    await store.selectBook(BOOK_ID);
    vi.mocked(libraryApi.deconstructBook).mockRejectedValue(
      new ApiClientError('写书角色尚未绑定可用模型', {
        code: 'AGENT_ROLE_UNBOUND',
        status: 409,
      }),
    );

    const created = await store.deconstructActiveBook();

    expect(created).toBeNull();
    expect(store.errorCode).toBe('AGENT_ROLE_UNBOUND');
    expect(store.needsModelSetup).toBe(true);
    expect(store.activeBook?.hasBlueprint).toBe(false);
    expect(store.blueprints).toHaveLength(0);

    store.clearError();
    expect(store.needsModelSetup).toBe(false);
  });

  it('蓝图库筛选分页与在线精调保存、删除同步', async () => {
    const store = useLibraryStore();
    const blueprint = makeBlueprint();
    mockBlueprintList([blueprint], 1);

    await store.loadBlueprints();
    expect(store.blueprints).toHaveLength(1);

    store.setBlueprintPlatformFilter('qidian');
    store.setBlueprintQFilter('灯河');
    await store.loadBlueprints();
    expect(libraryApi.listBlueprints).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: PAGINATION.defaultPageSize,
      platformFlavor: 'qidian',
      q: '灯河',
    });

    // 打开详情
    vi.mocked(libraryApi.getBlueprint).mockResolvedValue(blueprint);
    await store.openBlueprint(BLUEPRINT_ID);
    expect(store.activeBlueprint?.id).toBe(BLUEPRINT_ID);

    // 在线精调 promptDirective
    const updated = makeBlueprint({
      title: '长夜灯河 · 精调版',
      blueprint: {
        ...blueprint.blueprint,
        promptDirective: '短句推进，章末留钩子。',
      },
    });
    vi.mocked(libraryApi.updateBlueprint).mockResolvedValue(updated);
    const saved = await store.updateBlueprint(BLUEPRINT_ID, {
      title: '长夜灯河 · 精调版',
      blueprint: updated.blueprint,
    });
    expect(saved?.title).toBe('长夜灯河 · 精调版');
    expect(store.activeBlueprint?.blueprint.promptDirective).toBe('短句推进，章末留钩子。');
    expect(store.blueprints[0]?.title).toBe('长夜灯河 · 精调版');

    // 删除蓝图：列表与详情同步清理
    await store.deleteBlueprint(BLUEPRINT_ID);
    expect(store.blueprints).toHaveLength(0);
    expect(store.totalBlueprints).toBe(0);
    expect(store.activeBlueprint).toBeNull();
    expect(store.deletingBlueprintId).toBeNull();
  });

  it('蓝图删除后同步参考书的已拆书状态', async () => {
    const store = useLibraryStore();
    const blueprint = makeBlueprint();
    mockBookList([makeBookSummary({ hasBlueprint: true })]);
    mockBlueprintList([blueprint], 1);
    vi.mocked(libraryApi.getBook).mockResolvedValue(
      makeBookDetail({ hasBlueprint: true, blueprints: [blueprint] }),
    );

    await store.loadBooks();
    await store.selectBook(BOOK_ID);
    await store.loadBlueprints();

    await store.deleteBlueprint(BLUEPRINT_ID);

    expect(store.activeBook?.blueprints).toHaveLength(0);
    expect(store.activeBook?.hasBlueprint).toBe(false);
    expect(store.books[0]?.hasBlueprint).toBe(false);
  });

  it('一键绑定蓝图到作品，失败时收敛错误', async () => {
    const store = useLibraryStore();
    const blueprint = makeBlueprint();
    vi.mocked(libraryApi.setBookBinding).mockResolvedValue({ bookId: BOOK_ID, blueprint });

    const binding = await store.bindBlueprintToBook(BOOK_ID, BLUEPRINT_ID);
    expect(binding?.blueprint?.id).toBe(BLUEPRINT_ID);
    expect(libraryApi.setBookBinding).toHaveBeenCalledWith(BOOK_ID, BLUEPRINT_ID);
    expect(store.blueprintSaving).toBe(false);

    vi.mocked(libraryApi.setBookBinding).mockResolvedValue({ bookId: BOOK_ID, blueprint: null });
    const unbound = await store.bindBlueprintToBook(BOOK_ID, null);
    expect(unbound?.blueprint).toBeNull();

    vi.mocked(libraryApi.setBookBinding).mockRejectedValue(
      new ApiClientError('作品不存在', { code: 'NOT_FOUND', status: 404 }),
    );
    const failed = await store.bindBlueprintToBook(BOOK_ID, BLUEPRINT_ID_2);
    expect(failed).toBeNull();
    expect(store.errorCode).toBe('NOT_FOUND');
    expect(store.error).toBe('作品不存在');
  });

  it('删除参考书后保留拆书蓝图并把来源引用置空', async () => {
    const store = useLibraryStore();
    const blueprint = makeBlueprint();
    mockBookList([makeBookSummary({ hasBlueprint: true })], 2);
    mockBlueprintList([blueprint], 1);
    vi.mocked(libraryApi.getBook).mockResolvedValue(
      makeBookDetail({ hasBlueprint: true, blueprints: [blueprint] }),
    );

    await store.loadBooks();
    await store.selectBook(BOOK_ID);
    await store.loadBlueprints();

    const removed = await store.deleteBook(BOOK_ID);

    expect(removed).toBe(true);
    expect(libraryApi.deleteBook).toHaveBeenCalledWith(BOOK_ID);
    expect(store.books).toHaveLength(0);
    expect(store.totalBooks).toBe(1);
    expect(store.activeBook).toBeNull();
    // 蓝图独立存活，来源参考书引用置空
    expect(store.blueprints).toHaveLength(1);
    expect(store.blueprints[0]?.referenceBookId).toBeNull();
    expect(store.totalBlueprints).toBe(1);
    expect(store.deletingBookId).toBeNull();
  });
});
