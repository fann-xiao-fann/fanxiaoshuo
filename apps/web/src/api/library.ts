import {
  bookReferenceBindingResponseSchema,
  createReferenceBookSchema,
  deconstructReferenceBookSchema,
  importReferenceCatalogResponseSchema,
  importReferenceCatalogSchema,
  importReferenceEpubSchema,
  importReferenceTextSchema,
  referenceBlueprintDtoSchema,
  referenceBlueprintListResponseSchema,
  referenceBookDetailSchema,
  referenceBookListResponseSchema,
  referenceChapterDetailSchema,
  updateBookReferenceBindingSchema,
  updateReferenceBlueprintSchema,
  type BookReferenceBindingResponse,
  type CreateReferenceBookInputPayload,
  type DeconstructReferenceBookInputPayload,
  type ImportReferenceCatalogInputPayload,
  type ImportReferenceCatalogResponse,
  type ImportReferenceEpubInputPayload,
  type ImportReferenceTextInputPayload,
  type ReferenceBlueprintDto,
  type ReferenceBlueprintListResponse,
  type ReferenceBookDetail,
  type ReferenceBookListResponse,
  type ReferenceChapterDetail,
  type ReferencePlatform,
  type UpdateReferenceBlueprintInputPayload,
} from '@fanxiaoshuo/shared';
import { apiRequest, apiRequestVoid, type QueryValue, type RequestOptions } from './http';

/**
 * `/api/v1/library` 参考书库与 AI 拆书蓝图 API 客户端（Change 6）。
 *
 * 15 个接口的响应体全部使用 `@fanxiaoshuo/shared` 的 Zod 契约严格解析：
 * - 请求体在发出前先用共享 Schema 解析一次，让可选字段的默认值（平台风味、
 *   编码、角色、分页）与契约保持唯一来源，避免前端与服务端默认值漂移；
 * - 查询串的 `hasBlueprint` 显式转成 `'true' / 'false'` 字符串，兼容 Fastify
 *   把查询串全部按字符串解析的行为；
 * - 视图层只接触 DTO 类型，不重复判断 HTTP 状态码。
 */

function bookPath(refBookId: string): string {
  return `/library/books/${encodeURIComponent(refBookId)}`;
}

function blueprintPath(blueprintId: string): string {
  return `/library/blueprints/${encodeURIComponent(blueprintId)}`;
}

function bindingPath(bookId: string): string {
  return `/books/${encodeURIComponent(bookId)}/reference-blueprint`;
}

/**
 * 查询串清洗：共享查询 Schema 使用 `preprocess` 兼容空字符串，其 `z.input` 会退化为
 * `unknown`，这里改用显式强类型入参并逐项收敛为 HTTP 层可序列化的值。
 */
export interface ReferenceBookListQuery {
  platform?: ReferencePlatform;
  genre?: string;
  /** 书名 / 作者 / 标签 / 简介关键字 */
  q?: string;
  /** `true` 仅已拆书 / `false` 仅未拆书 / 省略表示全部 */
  hasBlueprint?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ReferenceBlueprintListQuery {
  platformFlavor?: ReferencePlatform;
  referenceBookId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

function asQueryValue(value: unknown): QueryValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return undefined;
}

export const libraryApi = {
  /* ------------------------------------------------------------------ */
  /*                              参考书库                              */
  /* ------------------------------------------------------------------ */

  /** `GET /library/books`：平台 / 题材 / 关键字 / 是否已拆书 + 分页。 */
  listBooks(
    query: ReferenceBookListQuery = {},
    options: RequestOptions = {},
  ): Promise<ReferenceBookListResponse> {
    return apiRequest('/library/books', referenceBookListResponseSchema, {
      ...options,
      query: {
        platform: asQueryValue(query.platform),
        genre: asQueryValue(query.genre),
        q: asQueryValue(query.q),
        hasBlueprint: asQueryValue(query.hasBlueprint),
        page: asQueryValue(query.page),
        pageSize: asQueryValue(query.pageSize),
      },
    });
  },

  /** `POST /library/books`：手工录入参考书（可附带样章）。 */
  createBook(payload: CreateReferenceBookInputPayload): Promise<ReferenceBookDetail> {
    const body = createReferenceBookSchema.parse(payload);
    return apiRequest('/library/books', referenceBookDetailSchema, { method: 'POST', body });
  },

  /** `POST /library/books/import-text`：导入 TXT / Markdown 文本或文件。 */
  importText(payload: ImportReferenceTextInputPayload): Promise<ReferenceBookDetail> {
    const body = importReferenceTextSchema.parse(payload);
    return apiRequest('/library/books/import-text', referenceBookDetailSchema, {
      method: 'POST',
      body,
    });
  },

  /** `POST /library/books/import-epub`：导入标准 EPUB 文件（Base64）。 */
  importEpub(payload: ImportReferenceEpubInputPayload): Promise<ReferenceBookDetail> {
    const body = importReferenceEpubSchema.parse(payload);
    return apiRequest('/library/books/import-epub', referenceBookDetailSchema, {
      method: 'POST',
      body,
    });
  },

  /** `POST /library/books/import-catalog`：批量导入 CSV / JSON 市场书单。 */
  importCatalog(
    payload: ImportReferenceCatalogInputPayload,
  ): Promise<ImportReferenceCatalogResponse> {
    const body = importReferenceCatalogSchema.parse(payload);
    return apiRequest('/library/books/import-catalog', importReferenceCatalogResponseSchema, {
      method: 'POST',
      body,
    });
  },

  /** `GET /library/books/:refBookId`：参考书详情（样章目录 + 已拆蓝图，不含正文）。 */
  getBook(refBookId: string, options: RequestOptions = {}): Promise<ReferenceBookDetail> {
    return apiRequest(bookPath(refBookId), referenceBookDetailSchema, options);
  },

  /** `GET /library/books/:refBookId/chapters/:chapterId`：按需读取单章正文。 */
  getChapter(
    refBookId: string,
    chapterId: string,
    options: RequestOptions = {},
  ): Promise<ReferenceChapterDetail> {
    return apiRequest(
      `${bookPath(refBookId)}/chapters/${encodeURIComponent(chapterId)}`,
      referenceChapterDetailSchema,
      options,
    );
  },

  /** `DELETE /library/books/:refBookId`：删除参考书（已拆蓝图保留）。 */
  deleteBook(refBookId: string): Promise<void> {
    return apiRequestVoid(bookPath(refBookId), { method: 'DELETE' });
  },

  /* ------------------------------------------------------------------ */
  /*                            AI 拆书与蓝图                           */
  /* ------------------------------------------------------------------ */

  /** `POST /library/books/:refBookId/deconstruct`：经统一网关 AI 拆书。 */
  deconstructBook(
    refBookId: string,
    payload: DeconstructReferenceBookInputPayload = {},
  ): Promise<ReferenceBlueprintDto> {
    const body = deconstructReferenceBookSchema.parse(payload);
    return apiRequest(`${bookPath(refBookId)}/deconstruct`, referenceBlueprintDtoSchema, {
      method: 'POST',
      body,
    });
  },

  /** `GET /library/blueprints`：蓝图库分页列表。 */
  listBlueprints(
    query: ReferenceBlueprintListQuery = {},
    options: RequestOptions = {},
  ): Promise<ReferenceBlueprintListResponse> {
    return apiRequest('/library/blueprints', referenceBlueprintListResponseSchema, {
      ...options,
      query: {
        platformFlavor: asQueryValue(query.platformFlavor),
        referenceBookId: asQueryValue(query.referenceBookId),
        q: asQueryValue(query.q),
        page: asQueryValue(query.page),
        pageSize: asQueryValue(query.pageSize),
      },
    });
  },

  /** `GET /library/blueprints/:blueprintId`：单份蓝图详情。 */
  getBlueprint(
    blueprintId: string,
    options: RequestOptions = {},
  ): Promise<ReferenceBlueprintDto> {
    return apiRequest(blueprintPath(blueprintId), referenceBlueprintDtoSchema, options);
  },

  /** `PATCH /library/blueprints/:blueprintId`：人工精调蓝图（即时生效）。 */
  updateBlueprint(
    blueprintId: string,
    payload: UpdateReferenceBlueprintInputPayload,
  ): Promise<ReferenceBlueprintDto> {
    const body = updateReferenceBlueprintSchema.parse(payload);
    return apiRequest(blueprintPath(blueprintId), referenceBlueprintDtoSchema, {
      method: 'PATCH',
      body,
    });
  },

  /** `DELETE /library/blueprints/:blueprintId`：删除蓝图（绑定关系级联清理）。 */
  deleteBlueprint(blueprintId: string): Promise<void> {
    return apiRequestVoid(blueprintPath(blueprintId), { method: 'DELETE' });
  },

  /* ------------------------------------------------------------------ */
  /*                          作品 ↔ 蓝图绑定                           */
  /* ------------------------------------------------------------------ */

  /** `GET /books/:bookId/reference-blueprint`：读取作品当前绑定的蓝图。 */
  getBookBinding(bookId: string, options: RequestOptions = {}): Promise<BookReferenceBindingResponse> {
    return apiRequest(bindingPath(bookId), bookReferenceBindingResponseSchema, options);
  },

  /** `PUT /books/:bookId/reference-blueprint`：绑定 / 解绑（`null` 解绑）。 */
  setBookBinding(
    bookId: string,
    blueprintId: string | null,
  ): Promise<BookReferenceBindingResponse> {
    const body = updateBookReferenceBindingSchema.parse({ blueprintId });
    return apiRequest(bindingPath(bookId), bookReferenceBindingResponseSchema, {
      method: 'PUT',
      body,
    });
  },
};
