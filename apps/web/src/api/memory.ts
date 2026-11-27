import {
  bookMemoryStatusResponseSchema,
  createStoryLedgerEntrySchema,
  reconcileChapterLedgerResponseSchema,
  reconcileChapterLedgerSchema,
  reindexBookMemoryResponseSchema,
  reindexBookMemorySchema,
  semanticMemorySearchResponseSchema,
  semanticMemorySearchSchema,
  storyLedgerEntryDtoSchema,
  storyLedgerListQuerySchema,
  storyLedgerListResponseSchema,
  updateStoryLedgerEntrySchema,
  type BookMemoryStatusResponse,
  type CreateStoryLedgerEntryInputPayload,
  type ReconcileChapterLedgerInputPayload,
  type ReconcileChapterLedgerResponse,
  type ReindexBookMemoryInputPayload,
  type ReindexBookMemoryResponse,
  type SemanticMemorySearchInputPayload,
  type SemanticMemorySearchResponse,
  type StoryLedgerEntryDto,
  type StoryLedgerListQueryPayload,
  type StoryLedgerListResponse,
  type UpdateStoryLedgerEntryInputPayload,
} from '@fanxiaoshuo/shared';
import { apiRequest, apiRequestVoid } from './http';

/**
 * 长文记忆层强类型客户端（Change 8）：
 * - 全书语义向量索引状态 / 重建 / 混合语义检索（`/books/:bookId/memory*`）；
 * - 人物状态与伏笔账本 CRUD（`/books/:bookId/ledger*`）；
 * - 从章节正文 AI 校准账本（`/chapters/:chapterId/ledger/reconcile`）。
 *
 * 所有请求体与响应体 100% 经 `@fanxiaoshuo/shared` 的 Zod 契约解析，
 * 视图层只接触 DTO 类型，不重复判断 HTTP 状态码。
 */

function bookPath(bookId: string): string {
  return `/books/${encodeURIComponent(bookId)}`;
}

function ledgerEntryPath(bookId: string, entryId: string): string {
  return `${bookPath(bookId)}/ledger/${encodeURIComponent(entryId)}`;
}

function chapterPath(chapterId: string): string {
  return `/chapters/${encodeURIComponent(chapterId)}`;
}

/** `GET /books/:bookId/memory/status`：本书向量索引覆盖率与默认向量模型。 */
export function getMemoryStatus(bookId: string): Promise<BookMemoryStatusResponse> {
  return apiRequest(`${bookPath(bookId)}/memory/status`, bookMemoryStatusResponseSchema);
}

/**
 * `POST /books/:bookId/memory/reindex`：重建设定卡与章节摘要向量索引。
 * `force = true` 时忽略既有向量全量重建，否则只补齐缺失向量。
 */
export function reindexMemory(
  bookId: string,
  payload: ReindexBookMemoryInputPayload = {},
): Promise<ReindexBookMemoryResponse> {
  const parsed = reindexBookMemorySchema.parse(payload);
  return apiRequest(`${bookPath(bookId)}/memory/reindex`, reindexBookMemoryResponseSchema, {
    method: 'POST',
    body: parsed,
  });
}

/** `POST /books/:bookId/memory/search`：设定卡 / 章节摘要 / 账本的混合语义检索。 */
export function searchMemory(
  bookId: string,
  payload: SemanticMemorySearchInputPayload,
): Promise<SemanticMemorySearchResponse> {
  const parsed = semanticMemorySearchSchema.parse(payload);
  return apiRequest(`${bookPath(bookId)}/memory/search`, semanticMemorySearchResponseSchema, {
    method: 'POST',
    body: parsed,
  });
}

/** `GET /books/:bookId/ledger`：按类型 / 状态 / 关键字筛选账本条目。 */
export function listLedger(
  bookId: string,
  query: StoryLedgerListQueryPayload = {},
): Promise<StoryLedgerListResponse> {
  const parsed = storyLedgerListQuerySchema.parse(query);
  return apiRequest(`${bookPath(bookId)}/ledger`, storyLedgerListResponseSchema, {
    query: {
      entryType: parsed.entryType,
      status: parsed.status,
      q: parsed.q,
    },
  });
}

/** `POST /books/:bookId/ledger`：新增条目（同类型同名幂等更新）。 */
export function createLedgerEntry(
  bookId: string,
  payload: CreateStoryLedgerEntryInputPayload,
): Promise<StoryLedgerEntryDto> {
  const parsed = createStoryLedgerEntrySchema.parse(payload);
  return apiRequest(`${bookPath(bookId)}/ledger`, storyLedgerEntryDtoSchema, {
    method: 'POST',
    body: parsed,
  });
}

/** `PATCH /books/:bookId/ledger/:entryId`：编辑状态 / 摘要 / 证据。 */
export function updateLedgerEntry(
  bookId: string,
  entryId: string,
  payload: UpdateStoryLedgerEntryInputPayload,
): Promise<StoryLedgerEntryDto> {
  const parsed = updateStoryLedgerEntrySchema.parse(payload);
  return apiRequest(ledgerEntryPath(bookId, entryId), storyLedgerEntryDtoSchema, {
    method: 'PATCH',
    body: parsed,
  });
}

/** `DELETE /books/:bookId/ledger/:entryId`。 */
export function deleteLedgerEntry(bookId: string, entryId: string): Promise<void> {
  return apiRequestVoid(ledgerEntryPath(bookId, entryId), { method: 'DELETE' });
}

/** `POST /chapters/:chapterId/ledger/reconcile`：经记忆管家从本章正文校准账本。 */
export function reconcileChapterLedger(
  chapterId: string,
  payload: ReconcileChapterLedgerInputPayload = {},
): Promise<ReconcileChapterLedgerResponse> {
  const parsed = reconcileChapterLedgerSchema.parse(payload);
  return apiRequest(
    `${chapterPath(chapterId)}/ledger/reconcile`,
    reconcileChapterLedgerResponseSchema,
    { method: 'POST', body: parsed },
  );
}
