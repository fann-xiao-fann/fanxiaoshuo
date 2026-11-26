import { randomUUID } from 'node:crypto';
import { countNovelWords } from '@fanxiaoshuo/shared';
import type {
  BookReferenceBindingRecord,
  CreateCatalogReferenceBookRecordInput,
  CreateReferenceBlueprintRecordInput,
  CreateReferenceBookRecordInput,
  ReferenceBlueprintListFilter,
  ReferenceBlueprintPage,
  ReferenceBlueprintRecord,
  ReferenceBookListFilter,
  ReferenceBookPage,
  ReferenceBookRecord,
  ReferenceChapterMetaRecord,
  ReferenceChapterRecord,
  ReferenceLibraryRepository,
  UpdateReferenceBlueprintRecordPatch,
} from '../../repositories/types.js';

/**
 * 参考书库仓储的内存实现（测试专用，与 Drizzle 实现逐条语义对齐）。
 *
 * 显式模拟 PostgreSQL 外键行为：
 * - 删除参考书 → 移除全部样章、删除作品绑定，蓝图 `referenceBookId` 置 `null`；
 * - 删除蓝图 → 删除引用该蓝图的作品绑定，并重算原参考书 `hasBlueprint`；
 * - 参考书 / 蓝图列表均按 `updatedAt DESC, id DESC` 分页。
 */

export interface InMemoryLibraryState {
  readonly books: Map<string, ReferenceBookRecord>;
  readonly chapters: Map<string, ReferenceChapterRecord>;
  readonly blueprints: Map<string, ReferenceBlueprintRecord>;
  readonly bindings: Map<string, BookReferenceBindingRecord>;
}

export interface InMemoryLibraryRepositories {
  readonly referenceLibrary: ReferenceLibraryRepository;
  readonly state: InMemoryLibraryState;
}

/** 大小写不敏感包含匹配。 */
function matches(haystack: string, keyword: string): boolean {
  return haystack.toLowerCase().includes(keyword.toLowerCase());
}

/** 所有关键字命中字段（书名 / 作者 / 题材 / 标签 / 简介）拼接。 */
function bookHaystack(book: ReferenceBookRecord): string {
  return [book.title, book.author, book.genre, book.tags.join(' '), book.synopsis].join('\n');
}

/** 蓝图关键字命中字段（标题 / 摘要 / 题材）。 */
function blueprintHaystack(blueprint: ReferenceBlueprintRecord): string {
  return [blueprint.title, blueprint.summary, blueprint.genre].join('\n');
}

export function createInMemoryReferenceLibraryRepository(options: {
  now: () => Date;
}): InMemoryLibraryRepositories {
  const now = options.now;
  const bookMap = new Map<string, ReferenceBookRecord>();
  const chapterMap = new Map<string, ReferenceChapterRecord>();
  const blueprintMap = new Map<string, ReferenceBlueprintRecord>();
  const bindingMap = new Map<string, BookReferenceBindingRecord>();

  /** 读取参考书并复制为新记录（保持不可变数据风格）。 */
  function replaceBook(bookId: string, patch: Partial<ReferenceBookRecord>): void {
    const current = bookMap.get(bookId);
    if (!current) {
      return;
    }
    bookMap.set(bookId, { ...current, ...patch });
  }

  /** 重算参考书 `hasBlueprint`。 */
  function recomputeHasBlueprint(bookId: string): void {
    const hasBlueprint = [...blueprintMap.values()].some(
      (blueprint) => blueprint.referenceBookId === bookId,
    );
    replaceBook(bookId, { hasBlueprint, updatedAt: now() });
  }

  const referenceLibrary: ReferenceLibraryRepository = {
    async createBook(input: CreateReferenceBookRecordInput): Promise<ReferenceBookRecord> {
      const at = now();
      const bookId = randomUUID();
      const chapterRecords: ReferenceChapterRecord[] = input.chapters.map((chapter, index) => ({
        id: randomUUID(),
        referenceBookId: bookId,
        chapterIndex: index,
        title: chapter.title,
        contentText: chapter.contentText,
        wordCount: countNovelWords(chapter.contentText),
        createdAt: at,
      }));
      const book: ReferenceBookRecord = {
        id: bookId,
        title: input.title,
        author: input.author,
        platform: input.platform,
        genre: input.genre,
        tags: [...input.tags],
        synopsis: input.synopsis,
        sourceType: input.sourceType,
        metrics: { ...input.metrics },
        chapterCount: chapterRecords.length,
        totalWordCount: chapterRecords.reduce((sum, chapter) => sum + chapter.wordCount, 0),
        hasBlueprint: false,
        createdAt: at,
        updatedAt: at,
      };
      bookMap.set(book.id, book);
      for (const chapter of chapterRecords) {
        chapterMap.set(chapter.id, chapter);
      }
      return book;
    },

    async createCatalogBooks(
      items: readonly CreateCatalogReferenceBookRecordInput[],
    ): Promise<ReferenceBookRecord[]> {
      const created: ReferenceBookRecord[] = [];
      for (const item of items) {
        const at = now();
        const record: ReferenceBookRecord = {
          id: randomUUID(),
          title: item.title,
          author: item.author,
          platform: item.platform,
          genre: item.genre,
          tags: [...item.tags],
          synopsis: item.synopsis,
          sourceType: 'catalog_csv',
          metrics: { ...item.metrics },
          chapterCount: 0,
          totalWordCount: 0,
          hasBlueprint: false,
          createdAt: at,
          updatedAt: at,
        };
        bookMap.set(record.id, record);
        created.push(record);
      }
      return created;
    },

    async listBooks(filter: ReferenceBookListFilter): Promise<ReferenceBookPage> {
      const filtered = [...bookMap.values()]
        .filter((book) =>
          filter.platform === undefined ? true : book.platform === filter.platform,
        )
        .filter((book) =>
          filter.genre === undefined || filter.genre.length === 0
            ? true
            : matches(book.genre, filter.genre),
        )
        .filter((book) =>
          filter.hasBlueprint === undefined ? true : book.hasBlueprint === filter.hasBlueprint,
        )
        .filter((book) =>
          filter.q === undefined || filter.q.length === 0
            ? true
            : matches(bookHaystack(book), filter.q),
        )
        .sort(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
        );

      const start = (filter.page - 1) * filter.pageSize;
      return {
        items: filtered.slice(start, start + filter.pageSize),
        total: filtered.length,
      };
    },

    async findBookById(id: string): Promise<ReferenceBookRecord | null> {
      return bookMap.get(id) ?? null;
    },

    async listChapters(referenceBookId: string): Promise<ReferenceChapterMetaRecord[]> {
      return [...chapterMap.values()]
        .filter((chapter) => chapter.referenceBookId === referenceBookId)
        .sort((a, b) => a.chapterIndex - b.chapterIndex)
        .map((chapter) => ({
          id: chapter.id,
          referenceBookId: chapter.referenceBookId,
          chapterIndex: chapter.chapterIndex,
          title: chapter.title,
          wordCount: chapter.wordCount,
          createdAt: chapter.createdAt,
        }));
    },

    async findChapter(
      referenceBookId: string,
      chapterId: string,
    ): Promise<ReferenceChapterRecord | null> {
      const chapter = chapterMap.get(chapterId);
      return chapter && chapter.referenceBookId === referenceBookId ? chapter : null;
    },

    async deleteBook(id: string): Promise<boolean> {
      if (!bookMap.delete(id)) {
        return false;
      }
      for (const [chapterId, chapter] of chapterMap) {
        if (chapter.referenceBookId === id) {
          chapterMap.delete(chapterId);
        }
      }
      for (const [blueprintId, blueprint] of blueprintMap) {
        if (blueprint.referenceBookId === id) {
          blueprintMap.set(blueprintId, { ...blueprint, referenceBookId: null });
        }
      }
      bindingMap.delete(id);
      return true;
    },

    async createBlueprint(
      input: CreateReferenceBlueprintRecordInput,
    ): Promise<ReferenceBlueprintRecord> {
      const at = now();
      const record: ReferenceBlueprintRecord = {
        id: randomUUID(),
        referenceBookId: input.referenceBookId,
        title: input.title,
        platformFlavor: input.platformFlavor,
        genre: input.genre,
        summary: input.summary,
        blueprint: input.blueprint,
        analyzedChapters: input.analyzedChapters,
        modelRef: input.modelRef,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        estimatedCostUsd: input.estimatedCostUsd,
        createdAt: at,
        updatedAt: at,
      };
      blueprintMap.set(record.id, record);
      if (record.referenceBookId !== null) {
        replaceBook(record.referenceBookId, { hasBlueprint: true, updatedAt: at });
      }
      return record;
    },

    async listBlueprints(filter: ReferenceBlueprintListFilter): Promise<ReferenceBlueprintPage> {
      const filtered = [...blueprintMap.values()]
        .filter((blueprint) =>
          filter.platformFlavor === undefined
            ? true
            : blueprint.platformFlavor === filter.platformFlavor,
        )
        .filter((blueprint) =>
          filter.referenceBookId === undefined
            ? true
            : blueprint.referenceBookId === filter.referenceBookId,
        )
        .filter((blueprint) =>
          filter.q === undefined || filter.q.length === 0
            ? true
            : matches(blueprintHaystack(blueprint), filter.q),
        )
        .sort(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
        );

      const start = (filter.page - 1) * filter.pageSize;
      return {
        items: filtered.slice(start, start + filter.pageSize),
        total: filtered.length,
      };
    },

    async listBlueprintsByBook(referenceBookId: string): Promise<ReferenceBlueprintRecord[]> {
      return [...blueprintMap.values()]
        .filter((blueprint) => blueprint.referenceBookId === referenceBookId)
        .sort(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
        );
    },

    async findBlueprintById(id: string): Promise<ReferenceBlueprintRecord | null> {
      return blueprintMap.get(id) ?? null;
    },

    async updateBlueprint(
      id: string,
      patch: UpdateReferenceBlueprintRecordPatch,
    ): Promise<ReferenceBlueprintRecord | null> {
      const current = blueprintMap.get(id);
      if (!current) {
        return null;
      }
      const next: ReferenceBlueprintRecord = {
        ...current,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.platformFlavor === undefined ? {} : { platformFlavor: patch.platformFlavor }),
        ...(patch.genre === undefined ? {} : { genre: patch.genre }),
        ...(patch.summary === undefined ? {} : { summary: patch.summary }),
        ...(patch.blueprint === undefined ? {} : { blueprint: patch.blueprint }),
        updatedAt: now(),
      };
      blueprintMap.set(id, next);
      return next;
    },

    async deleteBlueprint(id: string): Promise<boolean> {
      const current = blueprintMap.get(id);
      if (!current) {
        return false;
      }
      blueprintMap.delete(id);
      for (const [bookId, binding] of bindingMap) {
        if (binding.blueprintId === id) {
          bindingMap.delete(bookId);
        }
      }
      if (current.referenceBookId !== null) {
        recomputeHasBlueprint(current.referenceBookId);
      }
      return true;
    },

    async findBoundBlueprintByBookId(bookId: string): Promise<ReferenceBlueprintRecord | null> {
      const binding = bindingMap.get(bookId);
      if (!binding) {
        return null;
      }
      return blueprintMap.get(binding.blueprintId) ?? null;
    },

    async findBinding(bookId: string): Promise<BookReferenceBindingRecord | null> {
      return bindingMap.get(bookId) ?? null;
    },

    async upsertBinding(
      bookId: string,
      blueprintId: string,
    ): Promise<BookReferenceBindingRecord> {
      const at = now();
      const existing = bindingMap.get(bookId);
      const record: BookReferenceBindingRecord = {
        bookId,
        blueprintId,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      bindingMap.set(bookId, record);
      return record;
    },

    async deleteBinding(bookId: string): Promise<boolean> {
      return bindingMap.delete(bookId);
    },
  };

  return {
    referenceLibrary,
    state: {
      books: bookMap,
      chapters: chapterMap,
      blueprints: blueprintMap,
      bindings: bindingMap,
    },
  };
}
