import {
  PAGINATION,
  type BookReferenceBindingResponse,
  type CreateReferenceBookInputPayload,
  type DeconstructReferenceBookInputPayload,
  type ImportReferenceCatalogInputPayload,
  type ImportReferenceCatalogResponse,
  type ImportReferenceEpubInputPayload,
  type ImportReferenceTextInputPayload,
  type ReferenceBlueprintDto,
  type ReferenceBookDetail,
  type ReferenceBookSummary,
  type ReferenceChapterDetail,
  type ReferencePlatform,
  type UpdateReferenceBlueprintInputPayload,
} from '@fanxiaoshuo/shared';
import { defineStore } from 'pinia';
import { describeError, isApiClientError, type FrontendErrorCode } from '@/api/errors';
import {
  libraryApi,
  type ReferenceBlueprintListQuery,
  type ReferenceBookListQuery,
} from '@/api/library';

/**
 * 参考书库与 AI 拆书蓝图 Pinia Store（Change 6 · `/library`）。
 *
 * 状态口径：
 * - 参考书列表与蓝图列表各自维护筛选 + 分页，切换筛选统一回到第 1 页；
 * - 详情与单章正文分开存放：列表/详情只含目录元信息，正文按需懒加载；
 * - 所有写操作（导入 / 拆书 / 编辑 / 删除 / 绑定）失败一律收敛到 `error` +
 *   `errorCode` 并返回 `null / false`，视图层不需要 try/catch 包裹；
 * - 删除参考书后，其派生蓝图的 `referenceBookId` 在本地同步置为 `null`，
 *   与「清理原文仍保留风格蓝图」的服务端语义保持一致。
 */

/** 这些错误码说明写书角色 / 模型前置条件未满足，需要引导用户去模型配置中心。 */
export const LIBRARY_MODEL_SETUP_ERROR_CODES: readonly FrontendErrorCode[] = [
  'AGENT_ROLE_UNBOUND',
  'MODEL_DISABLED',
  'PROVIDER_DISABLED',
];

/** 参考书列表排序口径：服务端按更新时间倒序返回，前端不重排。 */
function mergeBookSummary(
  book: ReferenceBookSummary,
  patch: Partial<ReferenceBookSummary>,
): ReferenceBookSummary {
  return { ...book, ...patch };
}

interface LibraryState {
  /* 参考书列表与筛选 */
  books: ReferenceBookSummary[];
  totalBooks: number;
  bookPage: number;
  bookPageSize: number;
  platformFilter: ReferencePlatform | null;
  qFilter: string;
  hasBlueprintFilter: boolean | null;
  booksLoading: boolean;
  booksError: string | null;

  /* 当前参考书详情 / 单章正文 */
  activeBook: ReferenceBookDetail | null;
  activeBookLoading: boolean;
  activeChapter: ReferenceChapterDetail | null;
  activeChapterLoading: boolean;

  /* 拆书蓝图列表与筛选 */
  blueprints: ReferenceBlueprintDto[];
  totalBlueprints: number;
  blueprintPage: number;
  blueprintPageSize: number;
  blueprintPlatformFilter: ReferencePlatform | null;
  blueprintQFilter: string;
  blueprintsLoading: boolean;
  blueprintsError: string | null;

  /* 当前查看的蓝图 */
  activeBlueprint: ReferenceBlueprintDto | null;

  /* 写操作态 */
  importing: boolean;
  deconstructing: boolean;
  blueprintSaving: boolean;
  deletingBookId: string | null;
  deletingBlueprintId: string | null;

  /* 统一错误收敛 */
  error: string | null;
  errorCode: FrontendErrorCode | null;
}

export const useLibraryStore = defineStore('fx-library', {
  state: (): LibraryState => ({
    books: [],
    totalBooks: 0,
    bookPage: PAGINATION.defaultPage,
    bookPageSize: PAGINATION.defaultPageSize,
    platformFilter: null,
    qFilter: '',
    hasBlueprintFilter: null,
    booksLoading: false,
    booksError: null,

    activeBook: null,
    activeBookLoading: false,
    activeChapter: null,
    activeChapterLoading: false,

    blueprints: [],
    totalBlueprints: 0,
    blueprintPage: PAGINATION.defaultPage,
    blueprintPageSize: PAGINATION.defaultPageSize,
    blueprintPlatformFilter: null,
    blueprintQFilter: '',
    blueprintsLoading: false,
    blueprintsError: null,

    activeBlueprint: null,

    importing: false,
    deconstructing: false,
    blueprintSaving: false,
    deletingBookId: null,
    deletingBlueprintId: null,

    error: null,
    errorCode: null,
  }),

  getters: {
    /** 是否因角色未绑定 / 模型停用而失败（展示「去配置模型」引导）。 */
    needsModelSetup(state): boolean {
      return state.errorCode !== null && LIBRARY_MODEL_SETUP_ERROR_CODES.includes(state.errorCode);
    },

    totalBookPages(state): number {
      if (state.bookPageSize <= 0) {
        return 1;
      }
      return Math.max(1, Math.ceil(state.totalBooks / state.bookPageSize));
    },

    totalBlueprintPages(state): number {
      if (state.blueprintPageSize <= 0) {
        return 1;
      }
      return Math.max(1, Math.ceil(state.totalBlueprints / state.blueprintPageSize));
    },

    isBooksEmpty(state): boolean {
      return !state.booksLoading && state.books.length === 0;
    },

    isBlueprintsEmpty(state): boolean {
      return !state.blueprintsLoading && state.blueprints.length === 0;
    },

    /** 是否存在有效的筛选条件（用于空态文案区分「尚未导入」与「无匹配」）。 */
    hasBookFilters(state): boolean {
      return (
        state.platformFilter !== null ||
        state.qFilter.trim().length > 0 ||
        state.hasBlueprintFilter !== null
      );
    },

    /** 当前参考书已拆出的蓝图数量。 */
    activeBookBlueprintCount(state): number {
      return state.activeBook?.blueprints.length ?? 0;
    },
  },

  actions: {
    /* ------------------------------------------------------------------ */
    /*                              错误收敛                              */
    /* ------------------------------------------------------------------ */

    clearError(): void {
      this.error = null;
      this.errorCode = null;
    },

    /** 统一的失败收敛：写入 `error` / `errorCode` 并返回该错误提示。 */
    failWith(error: unknown): string {
      this.error = describeError(error);
      this.errorCode = isApiClientError(error) ? error.code : null;
      return this.error;
    },

    /* ------------------------------------------------------------------ */
    /*                              参考书库                              */
    /* ------------------------------------------------------------------ */

    buildBookQuery(): ReferenceBookListQuery {
      return {
        page: this.bookPage,
        pageSize: this.bookPageSize,
        ...(this.platformFilter === null ? {} : { platform: this.platformFilter }),
        ...(this.qFilter.trim().length === 0 ? {} : { q: this.qFilter.trim() }),
        ...(this.hasBlueprintFilter === null
          ? {}
          : { hasBlueprint: this.hasBlueprintFilter }),
      };
    },

    async loadBooks(): Promise<void> {
      this.booksLoading = true;
      this.booksError = null;
      try {
        const response = await libraryApi.listBooks(this.buildBookQuery());
        this.books = response.items;
        this.totalBooks = response.total;
        this.bookPage = response.page;
        this.bookPageSize = response.pageSize;
        // 当前详情若已不在列表（或已被删除）则一并收敛，避免展示幽灵详情
        if (
          this.activeBook !== null &&
          !response.items.some((book) => book.id === this.activeBook?.id)
        ) {
          this.activeBook = null;
          this.activeChapter = null;
        }
      } catch (error) {
        this.booksError = this.failWith(error);
      } finally {
        this.booksLoading = false;
      }
    },

    setPlatformFilter(platform: ReferencePlatform | null): void {
      this.platformFilter = platform;
      this.bookPage = PAGINATION.defaultPage;
    },

    setQFilter(q: string): void {
      this.qFilter = q;
      this.bookPage = PAGINATION.defaultPage;
    },

    setHasBlueprintFilter(value: boolean | null): void {
      this.hasBlueprintFilter = value;
      this.bookPage = PAGINATION.defaultPage;
    },

    resetBookFilters(): void {
      this.platformFilter = null;
      this.qFilter = '';
      this.hasBlueprintFilter = null;
      this.bookPage = PAGINATION.defaultPage;
    },

    async goToBookPage(page: number): Promise<void> {
      if (page < 1 || page === this.bookPage) {
        return;
      }
      this.bookPage = page;
      await this.loadBooks();
    },

    /** 打开参考书详情（样章目录 + 已拆蓝图，正文仍按需加载）。 */
    async selectBook(refBookId: string): Promise<ReferenceBookDetail | null> {
      this.activeBookLoading = true;
      this.activeChapter = null;
      this.error = null;
      this.errorCode = null;
      try {
        const detail = await libraryApi.getBook(refBookId);
        this.activeBook = detail;
        this.syncBookSummary(detail);
        return detail;
      } catch (error) {
        this.activeBook = null;
        this.failWith(error);
        return null;
      } finally {
        this.activeBookLoading = false;
      }
    },

    closeActiveBook(): void {
      this.activeBook = null;
      this.activeChapter = null;
    },

    /** 按需读取单章正文（跨书或不存在时服务端返回 404）。 */
    async openChapter(chapterId: string): Promise<ReferenceChapterDetail | null> {
      const bookId = this.activeBook?.id;
      if (bookId === undefined) {
        this.error = '请先选择一本参考书再阅读样章。';
        this.errorCode = null;
        return null;
      }
      this.activeChapterLoading = true;
      this.error = null;
      this.errorCode = null;
      try {
        const chapter = await libraryApi.getChapter(bookId, chapterId);
        this.activeChapter = chapter;
        return chapter;
      } catch (error) {
        this.activeChapter = null;
        this.failWith(error);
        return null;
      } finally {
        this.activeChapterLoading = false;
      }
    },

    closeChapter(): void {
      this.activeChapter = null;
    },

    /* ------------------------------------------------------------------ */
    /*                                导入                                */
    /* ------------------------------------------------------------------ */

    /** 导入成功后的统一收口：插入列表头部、选中详情并清空错误。 */
    applyImportedBook(detail: ReferenceBookDetail): void {
      this.books = [detail, ...this.books.filter((book) => book.id !== detail.id)];
      this.totalBooks = Math.max(this.totalBooks, this.books.length);
      this.activeBook = detail;
      this.activeChapter = null;
      this.error = null;
      this.errorCode = null;
    },

    /** 手工录入参考书（可附带手动整理的样章）。 */
    async createBook(
      payload: CreateReferenceBookInputPayload,
    ): Promise<ReferenceBookDetail | null> {
      this.importing = true;
      this.error = null;
      this.errorCode = null;
      try {
        const detail = await libraryApi.createBook(payload);
        this.applyImportedBook(detail);
        return detail;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.importing = false;
      }
    },

    /** 导入 TXT / Markdown（粘贴文本或本地文件 Base64）。 */
    async importText(
      payload: ImportReferenceTextInputPayload,
    ): Promise<ReferenceBookDetail | null> {
      this.importing = true;
      this.error = null;
      this.errorCode = null;
      try {
        const detail = await libraryApi.importText(payload);
        this.applyImportedBook(detail);
        return detail;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.importing = false;
      }
    },

    /** 导入标准 EPUB 文件（Base64）。 */
    async importEpub(
      payload: ImportReferenceEpubInputPayload,
    ): Promise<ReferenceBookDetail | null> {
      this.importing = true;
      this.error = null;
      this.errorCode = null;
      try {
        const detail = await libraryApi.importEpub(payload);
        this.applyImportedBook(detail);
        return detail;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.importing = false;
      }
    },

    /** 批量导入市场书单（CSV / JSON），仅书单条目、不含正文。 */
    async importCatalog(
      payload: ImportReferenceCatalogInputPayload,
    ): Promise<ImportReferenceCatalogResponse | null> {
      this.importing = true;
      this.error = null;
      this.errorCode = null;
      try {
        const response = await libraryApi.importCatalog(payload);
        const importedIds = new Set(response.items.map((item) => item.id));
        this.books = [...response.items, ...this.books.filter((book) => !importedIds.has(book.id))];
        this.totalBooks = Math.max(this.totalBooks + response.importedCount, this.books.length);
        return response;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.importing = false;
      }
    },

    /* ------------------------------------------------------------------ */
    /*                          删除参考书                                */
    /* ------------------------------------------------------------------ */

    /**
     * 删除参考书：级联清理样章，但已拆出的蓝图必须独立存活。
     * 本地同步把相关蓝图的 `referenceBookId` 置空，避免详情抽屉出现死链。
     */
    async deleteBook(refBookId: string): Promise<boolean> {
      this.deletingBookId = refBookId;
      this.error = null;
      this.errorCode = null;
      try {
        await libraryApi.deleteBook(refBookId);
        this.books = this.books.filter((book) => book.id !== refBookId);
        this.totalBooks = Math.max(0, this.totalBooks - 1);
        this.blueprints = this.blueprints.map((blueprint) =>
          blueprint.referenceBookId === refBookId
            ? { ...blueprint, referenceBookId: null }
            : blueprint,
        );
        if (this.activeBlueprint !== null && this.activeBlueprint.referenceBookId === refBookId) {
          this.activeBlueprint = { ...this.activeBlueprint, referenceBookId: null };
        }
        if (this.activeBook !== null && this.activeBook.id === refBookId) {
          this.activeBook = null;
          this.activeChapter = null;
        }
        return true;
      } catch (error) {
        this.failWith(error);
        return false;
      } finally {
        this.deletingBookId = null;
      }
    },

    /* ------------------------------------------------------------------ */
    /*                              AI 拆书                               */
    /* ------------------------------------------------------------------ */

    /**
     * 对当前选中的参考书发起 AI 拆书。
     *
     * 默认取样前 3 章与 `showrunner` 角色，服务端会前置校验角色模型绑定
     * （未绑定返回 `409 AGENT_ROLE_UNBOUND`，此处收敛为 `needsModelSetup`）。
     */
    async deconstructActiveBook(
      payload: DeconstructReferenceBookInputPayload = {},
    ): Promise<ReferenceBlueprintDto | null> {
      const book = this.activeBook;
      if (book === null) {
        this.error = '请先选择一本参考书再发起 AI 拆书。';
        this.errorCode = null;
        return null;
      }
      this.deconstructing = true;
      this.error = null;
      this.errorCode = null;
      try {
        const blueprint = await libraryApi.deconstructBook(book.id, payload);
        this.activeBook = {
          ...book,
          hasBlueprint: true,
          blueprints: [blueprint, ...book.blueprints],
        };
        this.upsertBlueprint(blueprint);
        if (this.books.some((item) => item.id === book.id)) {
          this.books = this.books.map((item) =>
            item.id === book.id ? mergeBookSummary(item, { hasBlueprint: true }) : item,
          );
        }
        return blueprint;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.deconstructing = false;
      }
    },

    /* ------------------------------------------------------------------ */
    /*                              蓝图库                                */
    /* ------------------------------------------------------------------ */

    buildBlueprintQuery(): ReferenceBlueprintListQuery {
      return {
        page: this.blueprintPage,
        pageSize: this.blueprintPageSize,
        ...(this.blueprintPlatformFilter === null
          ? {}
          : { platformFlavor: this.blueprintPlatformFilter }),
        ...(this.blueprintQFilter.trim().length === 0 ? {} : { q: this.blueprintQFilter.trim() }),
      };
    },

    async loadBlueprints(): Promise<void> {
      this.blueprintsLoading = true;
      this.blueprintsError = null;
      try {
        const response = await libraryApi.listBlueprints(this.buildBlueprintQuery());
        this.blueprints = response.items;
        this.totalBlueprints = response.total;
        this.blueprintPage = response.page;
        this.blueprintPageSize = response.pageSize;
      } catch (error) {
        this.blueprintsError = this.failWith(error);
      } finally {
        this.blueprintsLoading = false;
      }
    },

    setBlueprintPlatformFilter(platform: ReferencePlatform | null): void {
      this.blueprintPlatformFilter = platform;
      this.blueprintPage = PAGINATION.defaultPage;
    },

    setBlueprintQFilter(q: string): void {
      this.blueprintQFilter = q;
      this.blueprintPage = PAGINATION.defaultPage;
    },

    resetBlueprintFilters(): void {
      this.blueprintPlatformFilter = null;
      this.blueprintQFilter = '';
      this.blueprintPage = PAGINATION.defaultPage;
    },

    async goToBlueprintPage(page: number): Promise<void> {
      if (page < 1 || page === this.blueprintPage) {
        return;
      }
      this.blueprintPage = page;
      await this.loadBlueprints();
    },

    /** 打开蓝图详情抽屉（重新拉取，确保拿到最新人工精调结果）。 */
    async openBlueprint(blueprintId: string): Promise<ReferenceBlueprintDto | null> {
      this.error = null;
      this.errorCode = null;
      try {
        const blueprint = await libraryApi.getBlueprint(blueprintId);
        this.activeBlueprint = blueprint;
        this.upsertBlueprint(blueprint);
        return blueprint;
      } catch (error) {
        this.failWith(error);
        return null;
      }
    },

    closeBlueprint(): void {
      this.activeBlueprint = null;
    },

    /** 人工精调并保存蓝图（`title` / `summary` / `promptDirective` 等）。 */
    async updateBlueprint(
      blueprintId: string,
      payload: UpdateReferenceBlueprintInputPayload,
    ): Promise<ReferenceBlueprintDto | null> {
      this.blueprintSaving = true;
      this.error = null;
      this.errorCode = null;
      try {
        const blueprint = await libraryApi.updateBlueprint(blueprintId, payload);
        this.activeBlueprint = blueprint;
        this.upsertBlueprint(blueprint);
        if (this.activeBook !== null) {
          this.activeBook = {
            ...this.activeBook,
            blueprints: this.activeBook.blueprints.map((item) =>
              item.id === blueprint.id ? blueprint : item,
            ),
          };
        }
        return blueprint;
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.blueprintSaving = false;
      }
    },

    /** 删除蓝图：绑定关系级联清理，参考书 `hasBlueprint` 同步重算。 */
    async deleteBlueprint(blueprintId: string): Promise<boolean> {
      this.deletingBlueprintId = blueprintId;
      this.error = null;
      this.errorCode = null;
      try {
        await libraryApi.deleteBlueprint(blueprintId);
        this.blueprints = this.blueprints.filter((blueprint) => blueprint.id !== blueprintId);
        this.totalBlueprints = Math.max(0, this.totalBlueprints - 1);
        if (this.activeBlueprint !== null && this.activeBlueprint.id === blueprintId) {
          this.activeBlueprint = null;
        }
        if (this.activeBook !== null) {
          const remaining = this.activeBook.blueprints.filter(
            (blueprint) => blueprint.id !== blueprintId,
          );
          this.activeBook = {
            ...this.activeBook,
            blueprints: remaining,
            hasBlueprint: remaining.length > 0,
          };
          if (this.books.some((book) => book.id === this.activeBook?.id)) {
            this.books = this.books.map((book) =>
              book.id === this.activeBook?.id
                ? mergeBookSummary(book, { hasBlueprint: remaining.length > 0 })
                : book,
            );
          }
        }
        return true;
      } catch (error) {
        this.failWith(error);
        return false;
      } finally {
        this.deletingBlueprintId = null;
      }
    },

    /* ------------------------------------------------------------------ */
    /*                          作品 ↔ 蓝图绑定                           */
    /* ------------------------------------------------------------------ */

    /** 把蓝图一键绑定到作品（`null` 表示解绑）。 */
    async bindBlueprintToBook(
      bookId: string,
      blueprintId: string | null,
    ): Promise<BookReferenceBindingResponse | null> {
      this.blueprintSaving = true;
      this.error = null;
      this.errorCode = null;
      try {
        return await libraryApi.setBookBinding(bookId, blueprintId);
      } catch (error) {
        this.failWith(error);
        return null;
      } finally {
        this.blueprintSaving = false;
      }
    },

    /* ------------------------------------------------------------------ */
    /*                                内部                                */
    /* ------------------------------------------------------------------ */

    /** 详情 → 列表摘要同步（保持列表与详情口径一致）。 */
    syncBookSummary(detail: ReferenceBookDetail): void {
      if (!this.books.some((book) => book.id === detail.id)) {
        return;
      }
      this.books = this.books.map((book) =>
        book.id === detail.id
          ? mergeBookSummary(book, {
              hasBlueprint: detail.hasBlueprint,
              chapterCount: detail.chapterCount,
              totalWordCount: detail.totalWordCount,
              tags: detail.tags,
              updatedAt: detail.updatedAt,
            })
          : book,
      );
    },

    /** 蓝图列表内同步（不存在时插入头部并递增总数）。 */
    upsertBlueprint(blueprint: ReferenceBlueprintDto): void {
      const exists = this.blueprints.some((item) => item.id === blueprint.id);
      if (exists) {
        this.blueprints = this.blueprints.map((item) =>
          item.id === blueprint.id ? blueprint : item,
        );
        return;
      }
      this.blueprints = [blueprint, ...this.blueprints];
      this.totalBlueprints += 1;
    },
  },
});
