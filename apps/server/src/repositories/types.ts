import type {
  AgentRole,
  ApiErrorCode,
  BookStatus,
  ChapterStatus,
  ChapterSummarySource,
  KnowledgeCardCategory,
  ModelKind,
  ProviderProtocol,
  ReferenceBlueprintData,
  ReferenceBookMetrics,
  ReferencePlatform,
  ReferenceSourceType,
  RevisionSource,
  StoryLedgerEntryType,
  StoryLedgerSource,
  StoryLedgerStatus,
  ToolboxInputs,
  ToolboxOutput,
  ToolboxRunStatus,
  ToolboxToolId,
  UsageLogStatus,
  UsageSummary,
  WorkflowMode,
  WorkflowPauseReason,
  WorkflowRunConfig,
  WorkflowRunStatus,
  WorkflowStepStage,
  WorkflowStepStatus,
  WorkflowTemplate,
} from '@fanxiaoshuo/shared';
import type {
  ChapterBlueprint,
  WorkflowAuditReport,
  WorkflowDeslopReport,
} from '@fanxiaoshuo/shared';
import type { AgentRoleBindingInputPayload, CreateProviderInput } from '@fanxiaoshuo/shared';
import type { UsageLogRecordInput } from '@fanxiaoshuo/agents';

/**
 * Repository 层领域模型与接口。
 *
 * 设计目的：路由只依赖这些接口，生产环境注入 Drizzle 实现，
 * 测试环境注入内存实现，从而在无 Docker / 无 PostgreSQL 的情况下跑完整 `fastify.inject()` 集成测试。
 */

/** Provider 完整记录（含密文，仅服务端内部使用，禁止直接返回给客户端）。 */
export interface ProviderRecord {
  readonly id: string;
  readonly name: string;
  readonly protocol: ProviderProtocol;
  readonly baseUrl: string;
  readonly apiKeyEncrypted: string;
  readonly apiKeyMask: string;
  readonly isEnabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateProviderRecordInput {
  readonly name: string;
  readonly protocol: ProviderProtocol;
  readonly baseUrl: string;
  readonly apiKeyEncrypted: string;
  readonly apiKeyMask: string;
  readonly isEnabled: boolean;
}

export type UpdateProviderRecordPatch = Partial<
  Pick<
    ProviderRecord,
    'name' | 'protocol' | 'baseUrl' | 'apiKeyEncrypted' | 'apiKeyMask' | 'isEnabled'
  >
>;

export type DeleteResult = 'deleted' | 'not_found' | 'in_use';

export interface ProviderRepository {
  list(): Promise<ProviderRecord[]>;
  findById(id: string): Promise<ProviderRecord | null>;
  findByName(name: string): Promise<ProviderRecord | null>;
  create(input: CreateProviderRecordInput): Promise<ProviderRecord>;
  update(id: string, patch: UpdateProviderRecordPatch): Promise<ProviderRecord | null>;
  delete(id: string): Promise<DeleteResult>;
}

/** 模型记录（价格已由 numeric 字符串转为 number）。 */
export interface ModelRecord {
  readonly id: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly displayName: string;
  /** 模型能力分类（`chat` 对话写作 / `embedding` 语义向量） */
  readonly modelKind: ModelKind;
  readonly contextWindow: number | null;
  readonly inputPricePer1m: number;
  readonly outputPricePer1m: number;
  readonly isEnabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateModelRecordInput {
  readonly providerId: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly modelKind: ModelKind;
  readonly contextWindow: number | null;
  readonly inputPricePer1m: number;
  readonly outputPricePer1m: number;
  readonly isEnabled: boolean;
}

export type UpdateModelRecordPatch = Partial<
  Pick<
    ModelRecord,
    | 'modelId'
    | 'displayName'
    | 'modelKind'
    | 'contextWindow'
    | 'inputPricePer1m'
    | 'outputPricePer1m'
    | 'isEnabled'
  >
>;

/** 模型 + 所属 Provider（模型测通时解析上游配置）。 */
export interface ModelWithProviderRecord {
  readonly model: ModelRecord;
  readonly provider: ProviderRecord;
}

export interface ModelRepository {
  list(providerId?: string): Promise<ModelRecord[]>;
  findById(id: string): Promise<ModelRecord | null>;
  findWithProvider(id: string): Promise<ModelWithProviderRecord | null>;
  existsByProviderAndModelId(
    providerId: string,
    modelId: string,
    excludeModelRowId?: string,
  ): Promise<boolean>;
  create(input: CreateModelRecordInput): Promise<ModelRecord>;
  update(id: string, patch: UpdateModelRecordPatch): Promise<ModelRecord | null>;
  delete(id: string): Promise<DeleteResult>;
  /**
   * 全部「可用」的语义向量模型：所属 Provider 启用 + 自身启用 + `modelKind === 'embedding'`，
   * 按 `updatedAt DESC` 排序（首条即默认 Embedding 模型）。
   */
  findEnabledEmbeddingModels(): Promise<ModelWithProviderRecord[]>;
}

/** 角色绑定 + 关联模型/供应商摘要（用于角色路由面板）。 */
export interface AgentRoleBindingRecord {
  readonly role: AgentRole;
  readonly modelId: string;
  readonly temperature: number;
  readonly maxTokens: number | null;
  readonly updatedAt: Date;
  readonly model: ModelRecord | null;
  readonly provider: ProviderRecord | null;
}

export interface UpsertAgentRoleBindingInput {
  readonly role: AgentRole;
  readonly modelId: string;
  readonly temperature: number;
  readonly maxTokens: number | null;
}

export interface AgentRoleRepository {
  /** 仅返回已存在的绑定（GET 路由会补齐 4 个固定角色的未绑定视图）。 */
  list(): Promise<AgentRoleBindingRecord[]>;
  isModelBound(modelId: string): Promise<boolean>;
  upsert(input: UpsertAgentRoleBindingInput): Promise<void>;
  remove(role: AgentRole): Promise<void>;
}

/** 用量日志查询条件（时间已由 ISO 字符串解析为 Date）。 */
export interface UsageLogQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: UsageLogStatus;
  readonly role?: AgentRole;
  readonly scene?: string;
  readonly from?: Date;
  readonly to?: Date;
}

export interface UsageLogRecord {
  readonly id: string;
  readonly role: AgentRole | null;
  readonly providerId: string | null;
  readonly modelRef: string | null;
  readonly scene: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number | null;
  readonly status: UsageLogStatus;
  readonly errorCode: ApiErrorCode | null;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
}

export interface UsageLogPage {
  readonly items: UsageLogRecord[];
  readonly total: number;
  readonly summary: UsageSummary;
}

export interface UsageLogRepository {
  /** 追加一条不可篡改的审计记录，返回落盘后的主键与时间。 */
  insert(record: UsageLogRecordInput): Promise<{ id: string; createdAt: Date }>;
  query(query: UsageLogQuery): Promise<UsageLogPage>;
}

/** 便捷别名：Provider 创建入参（路由层复用共享契约类型）。 */
export type CreateProviderPayload = CreateProviderInput;

/** 便捷别名：角色绑定入参（共享契约的解析前类型）。 */
export type AgentRoleBindingPayload = AgentRoleBindingInputPayload;

/* -------------------------------------------------------------------------- */
/*                    书库 / 卷章 / 章节快照仓储（Change 2）                    */
/* -------------------------------------------------------------------------- */

/** 列表查询模式：`active` 仅未软删，`deleted` 仅回收站。 */
export type TrashScope = 'active' | 'deleted';

/** 书籍记录（含软删除标记，软删书籍仍是可恢复的完整记录）。 */
export interface BookRecord {
  readonly id: string;
  readonly title: string;
  readonly authorPenName: string;
  readonly genre: string;
  readonly status: BookStatus;
  readonly synopsis: string;
  readonly targetChapterWords: number;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 书籍记录 + 卷章/字数聚合（聚合只统计未软删的卷与章）。 */
export interface BookAggregateRecord {
  readonly book: BookRecord;
  readonly volumeCount: number;
  readonly chapterCount: number;
  readonly totalWordCount: number;
}

export interface CreateBookRecordInput {
  readonly title: string;
  readonly authorPenName: string;
  readonly genre: string;
  readonly status: BookStatus;
  readonly synopsis: string;
  readonly targetChapterWords: number;
}

export type UpdateBookRecordPatch = Partial<CreateBookRecordInput>;

/** 书架列表筛选条件（关键字由仓储做大小写不敏感模糊匹配）。 */
export interface BookListFilter {
  readonly status?: BookStatus | undefined;
  readonly q?: string | undefined;
  /** `exclude` 仅活跃作品（默认）；`only` 仅回收站作品 */
  readonly includeDeleted: 'exclude' | 'only';
}

export interface BookRepository {
  list(filter: BookListFilter): Promise<BookAggregateRecord[]>;
  /** 按主键读取（包含回收站中的书籍）；不存在返回 null。 */
  findById(id: string): Promise<BookRecord | null>;
  /** 书籍 + 聚合统计；不存在返回 null。 */
  findAggregateById(id: string): Promise<BookAggregateRecord | null>;
  create(input: CreateBookRecordInput): Promise<BookRecord>;
  update(id: string, patch: UpdateBookRecordPatch): Promise<BookRecord | null>;
  /** 软删除（幂等）：返回标记后的记录，书籍不存在返回 null。 */
  softDelete(id: string): Promise<BookRecord | null>;
  /** 从回收站恢复：返回恢复后的记录，书籍不存在返回 null。 */
  restore(id: string): Promise<BookRecord | null>;
  /** 永久删除（级联卷 / 章 / 快照）；记录不存在返回 false。 */
  purge(id: string): Promise<boolean>;
}

/** 分卷记录。 */
export interface VolumeRecord {
  readonly id: string;
  readonly bookId: string;
  readonly title: string;
  readonly summary: string;
  readonly sortOrder: number;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 分卷记录 + 卷内未删章节聚合。 */
export interface VolumeAggregateRecord {
  readonly volume: VolumeRecord;
  readonly chapterCount: number;
  readonly totalWordCount: number;
}

export interface CreateVolumeRecordInput {
  readonly bookId: string;
  readonly title: string;
  readonly summary: string;
  /** 省略时由仓储取 `max(sort_order) + 1` 追加到末尾 */
  readonly sortOrder?: number | undefined;
}

export type UpdateVolumeRecordPatch = Partial<Pick<VolumeRecord, 'title' | 'summary'>>;

export interface VolumeRepository {
  /** 按 `sortOrder` 升序返回本书分卷（含卷内章节聚合）。 */
  listByBook(bookId: string, scope: TrashScope): Promise<VolumeAggregateRecord[]>;
  findById(id: string): Promise<VolumeRecord | null>;
  create(input: CreateVolumeRecordInput): Promise<VolumeRecord>;
  update(id: string, patch: UpdateVolumeRecordPatch): Promise<VolumeRecord | null>;
  softDelete(id: string): Promise<VolumeRecord | null>;
  restore(id: string): Promise<VolumeRecord | null>;
  purge(id: string): Promise<boolean>;
  /** 单事务按数组下标重写 `sortOrder`。 */
  reorder(bookId: string, volumeIds: readonly string[]): Promise<void>;
}

/** 章节记录（含正文，仅编辑器 / 导出等必要场景读取）。 */
export interface ChapterRecord {
  readonly id: string;
  readonly bookId: string;
  readonly volumeId: string | null;
  readonly title: string;
  readonly sortOrder: number;
  readonly status: ChapterStatus;
  readonly contentText: string;
  readonly contentJson: unknown | null;
  readonly wordCount: number;
  readonly version: number;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 章节元信息（**不含正文**，卷章树与列表接口专用）。 */
export type ChapterMetaRecord = Omit<ChapterRecord, 'contentText' | 'contentJson'>;

export interface CreateChapterRecordInput {
  readonly bookId: string;
  readonly volumeId: string | null;
  readonly title: string;
  readonly status: ChapterStatus;
  /** 省略时由仓储按目标卷取 `max(sort_order) + 1` */
  readonly sortOrder?: number | undefined;
}

export type UpdateChapterMetaRecordPatch = Partial<
  Pick<ChapterRecord, 'title' | 'status' | 'volumeId' | 'sortOrder'>
>;

/** 单章重排 / 跨卷移动指令。 */
export interface ChapterReorderCommand {
  readonly chapterId: string;
  readonly volumeId: string | null;
  readonly sortOrder: number;
}

/** 正文保存入参（字数已由服务端重算）。 */
export interface SaveChapterContentRecordInput {
  readonly chapterId: string;
  readonly expectedVersion: number;
  readonly forceOverwrite: boolean;
  readonly title?: string | undefined;
  readonly contentText: string;
  /** 省略表示保留原 JSON */
  readonly contentJson?: unknown | undefined;
  readonly wordCount: number;
}

/**
 * 正文保存结果：
 * - `saved`：保存成功（`backupRevision` 仅在强制覆盖时非空）
 * - `conflict`：乐观锁版本已过期，`chapter` 为服务端最新记录
 * - `not_found`：章节不存在或已软删
 */
export type ChapterSaveOutcome =
  | {
      readonly status: 'saved';
      readonly chapter: ChapterRecord;
      readonly backupRevision: ChapterRevisionRecord | null;
    }
  | { readonly status: 'conflict'; readonly chapter: ChapterRecord }
  | { readonly status: 'not_found' };

export interface ChapterRepository {
  /** 本书章节元信息（`scope` 决定活跃 / 回收站），按卷与 `sortOrder` 排序。 */
  listByBook(bookId: string, scope: TrashScope): Promise<ChapterMetaRecord[]>;
  /** 本书全部章节（含正文），导出整本时使用。 */
  listWithContentByBook(bookId: string): Promise<ChapterRecord[]>;
  findById(id: string): Promise<ChapterRecord | null>;
  create(input: CreateChapterRecordInput): Promise<ChapterRecord>;
  updateMeta(id: string, patch: UpdateChapterMetaRecordPatch): Promise<ChapterRecord | null>;
  softDelete(id: string): Promise<ChapterRecord | null>;
  restore(id: string): Promise<ChapterRecord | null>;
  purge(id: string): Promise<boolean>;
  /** 乐观锁保存正文；`forceOverwrite` 时先落 `restore` 备份快照再写入。 */
  saveContent(input: SaveChapterContentRecordInput): Promise<ChapterSaveOutcome>;
  /**
   * 单事务原子应用 AI 正文：乐观锁校验 → `source: 'ai'` 不可变快照留底 → 更新正文与版本号。
   * 冲突时绝不写入脏快照。
   */
  applyAiContent(input: ApplyAiChapterContentRecordInput): Promise<ApplyAiChapterContentOutcome>;
  /** 单事务批量重写 `volumeId` 与 `sortOrder`（同卷排序 + 跨卷移动）。 */
  reorder(bookId: string, items: readonly ChapterReorderCommand[]): Promise<void>;
}

/** 章节历史快照记录（append-only，不可变）。 */
export interface ChapterRevisionRecord {
  readonly id: string;
  readonly chapterId: string;
  readonly version: number;
  readonly source: RevisionSource;
  readonly note: string;
  readonly titleSnapshot: string;
  readonly contentText: string;
  readonly contentJson: unknown | null;
  readonly wordCount: number;
  readonly createdAt: Date;
}

export interface CreateChapterRevisionRecordInput {
  readonly chapterId: string;
  readonly version: number;
  readonly source: RevisionSource;
  readonly note: string;
  readonly titleSnapshot: string;
  readonly contentText: string;
  readonly contentJson: unknown | null;
  readonly wordCount: number;
}

/** 回滚入参：`backup` 为当前正文留底，`restore` 为目标快照内容。 */
export interface RestoreChapterRevisionRecordInput {
  readonly chapterId: string;
  readonly backup: CreateChapterRevisionRecordInput;
  readonly restore: {
    readonly title: string;
    readonly contentText: string;
    readonly contentJson: unknown | null;
    readonly wordCount: number;
  };
}

export interface RestoreChapterRevisionResult {
  readonly chapter: ChapterRecord;
  readonly backupRevision: ChapterRevisionRecord;
}

export interface ChapterRevisionRepository {
  /** 按 `createdAt DESC, version DESC` 返回全部快照。 */
  listByChapter(chapterId: string): Promise<ChapterRevisionRecord[]>;
  findById(revisionId: string): Promise<ChapterRevisionRecord | null>;
  /** 最近一条快照（任意来源），用于判断正文是否有实质变更。 */
  findLatestByChapter(chapterId: string): Promise<ChapterRevisionRecord | null>;
  /** 最近一条指定来源的快照，用于自动快照节流。 */
  findLatestBySource(
    chapterId: string,
    source: RevisionSource,
  ): Promise<ChapterRevisionRecord | null>;
  create(input: CreateChapterRevisionRecordInput): Promise<ChapterRevisionRecord>;
  /**
   * 单事务安全回滚：先写入 `backup` 快照留底，再覆盖章节正文并递增 `version`。
   * 章节已不存在 / 已软删时返回 null。
   */
  restore(input: RestoreChapterRevisionRecordInput): Promise<RestoreChapterRevisionResult | null>;
}

/* -------------------------------------------------------------------------- */
/*                    Change 3：Book Bible 仓储（总大纲 / 设定卡 / 章节记忆）                    */
/* -------------------------------------------------------------------------- */

/** 全书总大纲记录（1:1 绑定书籍，`updatedAt` 为最近保存时间）。 */
export interface BookOutlineRecord {
  readonly bookId: string;
  readonly mainPlot: string;
  readonly worldSetting: string;
  readonly styleGuide: string;
  readonly endingPlan: string;
  readonly updatedAt: Date;
}

export interface UpsertBookOutlineRecordInput {
  readonly bookId: string;
  readonly mainPlot: string;
  readonly worldSetting: string;
  readonly styleGuide: string;
  readonly endingPlan: string;
}

export interface BookOutlineRepository {
  /** 读取本书总大纲；尚未填写返回 null（路由返回空默认结构，不返回 404）。 */
  findByBookId(bookId: string): Promise<BookOutlineRecord | null>;
  /** 整段覆盖写入（不存在则插入），返回落盘后的记录。 */
  upsert(input: UpsertBookOutlineRecordInput): Promise<BookOutlineRecord>;
}

/** 结构化设定卡记录（`embedding` 仅服务端内部使用，DTO 不下发原始向量）。 */
export interface KnowledgeCardRecord {
  readonly id: string;
  readonly bookId: string;
  readonly category: KnowledgeCardCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly aliases: string[];
  readonly tags: string[];
  readonly pinned: boolean;
  readonly sortOrder: number;
  readonly embedding: number[] | null;
  readonly embeddingModelRef: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 设定卡列表筛选（`q` 在标题 / 别名 / 摘要 / 正文上做大小写不敏感模糊匹配）。 */
export interface KnowledgeCardListFilter {
  readonly category?: KnowledgeCardCategory | undefined;
  readonly q?: string | undefined;
  readonly pinned?: boolean | undefined;
}

export interface CreateKnowledgeCardRecordInput {
  readonly bookId: string;
  readonly category: KnowledgeCardCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly aliases: string[];
  readonly tags: string[];
  readonly pinned: boolean;
  /** 省略时由仓储取该书 `max(sort_order) + 1` 追加到末尾 */
  readonly sortOrder?: number | undefined;
  readonly embedding?: number[] | null | undefined;
  readonly embeddingModelRef?: string | null | undefined;
}

export type UpdateKnowledgeCardRecordPatch = Partial<
  Pick<
    KnowledgeCardRecord,
    | 'category'
    | 'title'
    | 'summary'
    | 'content'
    | 'aliases'
    | 'tags'
    | 'pinned'
    | 'sortOrder'
    | 'embedding'
    | 'embeddingModelRef'
  >
>;

export interface KnowledgeCardRepository {
  /** 本书设定卡列表（`pinned` 优先，其次 `sortOrder` 升序）。 */
  listByBook(bookId: string, filter?: KnowledgeCardListFilter): Promise<KnowledgeCardRecord[]>;
  findById(id: string): Promise<KnowledgeCardRecord | null>;
  create(input: CreateKnowledgeCardRecordInput): Promise<KnowledgeCardRecord>;
  update(id: string, patch: UpdateKnowledgeCardRecordPatch): Promise<KnowledgeCardRecord | null>;
  /** 删除成功返回 true，记录不存在返回 false。 */
  delete(id: string): Promise<boolean>;
  /**
   * 仅回写语义向量与模型引用（Change 8 索引重建），不触碰 `updatedAt` 之外的业务字段；
   * 卡片不存在时静默忽略（并发删除后重建不应整体失败）。
   */
  updateEmbedding(cardId: string, embedding: number[], modelRef: string): Promise<void>;
}

/** 章节细纲与剧情摘要记录（`updatedAt` 为最近保存时间）。 */
export interface ChapterSummaryRecord {
  readonly chapterId: string;
  readonly bookId: string;
  readonly outline: string;
  readonly summary: string;
  readonly keyEvents: string[];
  readonly charactersPresent: string[];
  readonly source: ChapterSummarySource;
  /** 摘要语义向量（未向量化为 null） */
  readonly embedding: number[] | null;
  /** 生成该向量的模型引用 `provider/modelId` */
  readonly embeddingModelRef: string | null;
  readonly updatedAt: Date;
}

export interface UpsertChapterSummaryRecordInput {
  readonly chapterId: string;
  readonly bookId: string;
  readonly outline: string;
  readonly summary: string;
  readonly keyEvents: string[];
  readonly charactersPresent: string[];
  readonly source: ChapterSummarySource;
}

export interface ChapterSummaryRepository {
  findByChapterId(chapterId: string): Promise<ChapterSummaryRecord | null>;
  /** 本书全部章节记忆（按 `updatedAt` 升序），供上下文组装按阅读顺序筛选。 */
  listByBook(bookId: string): Promise<ChapterSummaryRecord[]>;
  /** 整条覆盖写入（不存在则插入），返回落盘后的记录。 */
  upsert(input: UpsertChapterSummaryRecordInput): Promise<ChapterSummaryRecord>;
  /** 仅回写摘要向量与模型引用（Change 8 索引重建），记录不存在时静默忽略。 */
  updateEmbedding(chapterId: string, embedding: number[], modelRef: string): Promise<void>;
}

/** 原子应用 AI 正文入参（字数已由服务端重算，`note` 用于快照备注）。 */
export interface ApplyAiChapterContentRecordInput {
  readonly chapterId: string;
  readonly expectedVersion: number;
  readonly contentText: string;
  /** 省略表示保留原 JSON */
  readonly contentJson?: unknown | undefined;
  readonly wordCount: number;
  readonly note: string;
}

/**
 * 原子应用 AI 正文结果：
 * - `applied`：写入成功，`backupRevision` 为应用前原稿的 `source: 'ai'` 快照
 * - `conflict`：乐观锁版本已过期（`chapter` 为服务端最新记录，未写入任何快照）
 * - `not_found`：章节不存在或已软删
 */
export type ApplyAiChapterContentOutcome =
  | {
      readonly status: 'applied';
      readonly chapter: ChapterRecord;
      readonly backupRevision: ChapterRevisionRecord;
    }
  | { readonly status: 'conflict'; readonly chapter: ChapterRecord }
  | { readonly status: 'not_found' };

/* -------------------------------------------------------------------------- */
/*               Change 4：批量流水线仓储（workflow_runs / workflow_steps）              */
/* -------------------------------------------------------------------------- */

/**
 * 批次领域记录（`books.title` 作为 `bookTitle` 冗余返回，列表 / 详情共用）。
 * `config` 为创建时冻结的配置快照（已严格符合 `workflowRunConfigSchema`）。
 */
export interface WorkflowRunRecord {
  readonly id: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly mode: WorkflowMode;
  readonly status: WorkflowRunStatus;
  /** 工作流模板（旧批次 / 未传时归一为 `standard`） */
  readonly template: WorkflowTemplate;
  readonly config: WorkflowRunConfig;
  /** 蓝图是否已由人工批准放行（`blueprint_hitl` Phase B 门禁） */
  readonly blueprintApproved: boolean;
  /** 蓝图批准时间（未批准为 `null`） */
  readonly approvedAt: Date | null;
  readonly totalSteps: number;
  readonly completedSteps: number;
  readonly failedSteps: number;
  /** 预算上限（`null` 表示不限制） */
  readonly maxCostUsd: number | null;
  readonly spentCostUsd: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly pauseRequested: boolean;
  readonly cancelRequested: boolean;
  readonly pauseReason: WorkflowPauseReason | null;
  readonly errorCode: ApiErrorCode | null;
  readonly errorMessage: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 单章步骤领域记录（`criticIssues` 由 `critic_issues_json` 容错归一化而来）。 */
export interface WorkflowStepRecord {
  readonly id: string;
  readonly runId: string;
  readonly chapterId: string;
  readonly stepIndex: number;
  readonly chapterTitleSnapshot: string;
  readonly status: WorkflowStepStatus;
  readonly stage: WorkflowStepStage;
  readonly reworkCount: number;
  readonly criticScore: number | null;
  readonly criticPassed: boolean | null;
  readonly criticSummary: string | null;
  readonly criticIssues: string[];
  /** 本章结构化蓝图（未规划 / 旧批次为 `null`） */
  readonly blueprint: ChapterBlueprint | null;
  /** 本章去 AI 味前后对比报告（未执行 / 旧批次为 `null`） */
  readonly deslopReport: WorkflowDeslopReport | null;
  /** 本章五维深度审校报告（仅 `deep_audit` 模板产出，否则为 `null`） */
  readonly auditReport: WorkflowAuditReport | null;
  readonly outputWordCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly backupRevisionId: string | null;
  readonly errorCode: ApiErrorCode | null;
  readonly errorMessage: string | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 批次详情：批次 + 按 `stepIndex` 升序的全部步骤。 */
export interface WorkflowRunDetailRecord extends WorkflowRunRecord {
  readonly steps: readonly WorkflowStepRecord[];
}

/** 创建批次时同步写入的单章步骤入参（`stepIndex` 由仓储按下标生成）。 */
export interface CreateWorkflowStepRecordInput {
  readonly chapterId: string;
  readonly chapterTitleSnapshot: string;
}

/** 单事务创建批次 + 全部步骤的入参。 */
export interface CreateWorkflowRunRecordInput {
  readonly bookId: string;
  readonly mode: WorkflowMode;
  /** 工作流模板（持久化到 `workflow_runs.template`） */
  readonly template: WorkflowTemplate;
  readonly config: WorkflowRunConfig;
  readonly maxCostUsd: number | null;
  readonly steps: readonly CreateWorkflowStepRecordInput[];
}

/** 批次列表筛选（`createdAt DESC` 分页）。 */
export interface WorkflowRunListFilter {
  readonly bookId?: string | undefined;
  readonly status?: WorkflowRunStatus | undefined;
  readonly template?: WorkflowTemplate | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/** 批次分页结果。 */
export interface WorkflowRunPage {
  readonly items: readonly WorkflowRunRecord[];
  readonly total: number;
}

/** 断点续跑入参（可选上调预算上限）。 */
export interface ResumeWorkflowRunRecordInput {
  /** `undefined` 保持原值；`null` 解除预算上限 */
  readonly maxCostUsd?: number | null | undefined;
}

/** 蓝图批准放行入参（可选上调预算上限 + 批准时间）。 */
export interface ApproveWorkflowRunRecordInput {
  /** `undefined` 保持原值；`null` 解除预算上限 */
  readonly maxCostUsd?: number | null | undefined;
  /** 批准时间（由路由层时钟注入，便于测试可控） */
  readonly approvedAt: Date;
}

/**
 * 批量流水线仓储。
 *
 * 所有状态机变更（暂停 / 续跑 / 取消 / 单步重试）均以**单事务**写入，
 * 保证 Worker 侧读取到的批次汇总字段与步骤真实状态永不脱节。
 */
export interface WorkflowRunRepository {
  /** 按 `createdAt DESC` 分页，附带 `books.title`。 */
  list(filter: WorkflowRunListFilter): Promise<WorkflowRunPage>;
  /** 批次详情（含按 `stepIndex ASC` 排序的全部步骤）；不存在返回 null。 */
  findDetailById(runId: string): Promise<WorkflowRunDetailRecord | null>;
  /** 单事务写入批次与全部步骤，返回完整详情。 */
  createWithSteps(input: CreateWorkflowRunRecordInput): Promise<WorkflowRunDetailRecord>;
  /**
   * 请求暂停：`queued` 直接收敛为 `paused(USER_PAUSED)`；
   * `running` 仅置 `pauseRequested`，由 Worker 在安全断点落下暂停。
   */
  requestPause(runId: string): Promise<WorkflowRunDetailRecord | null>;
  /**
   * 断点续跑：重置 `failed` / `skipped` 步骤为 `pending`（**保留全部 `completed`**），
   * 清空错误与预算熔断标记后重新置 `queued`；可选上调预算上限。
   */
  resume(
    runId: string,
    input?: ResumeWorkflowRunRecordInput,
  ): Promise<WorkflowRunDetailRecord | null>;
  /**
   * 取消批次：`queued` / `paused` 立即收敛为 `cancelled` 并把未完成步骤置 `skipped`；
   * `running` 仅置 `cancelRequested`。
   */
  cancel(runId: string): Promise<WorkflowRunDetailRecord | null>;
  /** 重试单个失败步骤：仅重置该步骤并递减 `failedSteps`，批次重新入队。 */
  retryStep(runId: string, stepId: string): Promise<WorkflowRunDetailRecord | null>;
  /**
   * 在线保存单章结构化蓝图（仅 `awaiting_approval` / `paused` 由路由层把关）。
   * 步骤不属于该批次时返回 `null`。
   */
  updateStepBlueprint(
    runId: string,
    stepId: string,
    blueprint: ChapterBlueprint,
  ): Promise<WorkflowStepRecord | null>;
  /**
   * 蓝图批准放行（`blueprint_hitl` Phase B）：单事务置 `blueprintApproved` / `approvedAt`、
   * `status = 'queued'`、清空暂停 / 取消 / 错误标记、可选上调预算上限，
   * 并把未完成步骤复位为 `status = 'pending', stage = 'idle'`（**保留全部 `blueprint_json`**）。
   */
  approveRun(
    runId: string,
    input: ApproveWorkflowRunRecordInput,
  ): Promise<WorkflowRunDetailRecord | null>;
  /** 删除批次（级联清理步骤）；不存在返回 false。 */
  delete(runId: string): Promise<boolean>;
}

/* -------------------------------------------------------------------------- */
/*                 Change 5：创作工具盒运行历史（toolbox_runs）                 */
/* -------------------------------------------------------------------------- */

/** 创作工具盒运行记录（`inputs` / `output` 已由 jsonb 归一为契约结构）。 */
export interface ToolboxRunRecord {
  readonly id: string;
  readonly toolId: ToolboxToolId;
  /** 关联书籍（删书后历史保留，置为 null） */
  readonly bookId: string | null;
  /** 实际执行的写书角色 */
  readonly role: AgentRole;
  readonly status: ToolboxRunStatus;
  /** `validateToolboxInputs` 归一后的输入（含默认值补全） */
  readonly inputs: ToolboxInputs;
  /** 规范化结构化产出（失败时为 null） */
  readonly output: ToolboxOutput | null;
  readonly modelRef: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
  readonly errorCode: ApiErrorCode | null;
  /** 已脱敏错误摘要（禁止包含明文 API Key） */
  readonly errorMessage: string | null;
  readonly createdAt: Date;
}

/** 追加一条运行记录的入参（`createdAt` 由数据库生成）。 */
export interface CreateToolboxRunInput {
  readonly toolId: ToolboxToolId;
  readonly bookId: string | null;
  readonly role: AgentRole;
  readonly status: ToolboxRunStatus;
  readonly inputs: ToolboxInputs;
  readonly output: ToolboxOutput | null;
  readonly modelRef: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
  readonly errorCode: ApiErrorCode | null;
  readonly errorMessage: string | null;
}

/** 运行历史列表筛选（`createdAt DESC` 分页）。 */
export interface ToolboxRunListFilter {
  readonly toolId?: ToolboxToolId | undefined;
  readonly bookId?: string | undefined;
  readonly status?: ToolboxRunStatus | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/** 运行历史分页结果。 */
export interface ToolboxRunPage {
  readonly items: readonly ToolboxRunRecord[];
  readonly total: number;
}

/**
 * 创作工具盒运行历史仓储。
 *
 * 历史记录只追加与删除，**不提供任何写入后修改**：`inputs` / `output` 为执行快照，
 * 删除历史不影响已回写到 Book Bible 的设定卡与全书总大纲。
 */
export interface ToolboxRunRepository {
  create(input: CreateToolboxRunInput): Promise<ToolboxRunRecord>;
  findById(runId: string): Promise<ToolboxRunRecord | null>;
  /** 按 `createdAt DESC` 分页，支持 `toolId` / `bookId` / `status` 筛选。 */
  list(filter: ToolboxRunListFilter): Promise<ToolboxRunPage>;
  /** 删除历史记录；不存在返回 false。 */
  delete(runId: string): Promise<boolean>;
}

/* -------------------------------------------------------------------------- */
/*            Change 6：参考书库 / 样章 / 拆书蓝图 / 作品 ↔ 蓝图绑定            */
/* -------------------------------------------------------------------------- */

/** 参考书领域记录（聚合章节数与总字数由仓储维护）。 */
export interface ReferenceBookRecord {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly platform: ReferencePlatform;
  readonly genre: string;
  readonly tags: string[];
  readonly synopsis: string;
  readonly sourceType: ReferenceSourceType;
  readonly metrics: ReferenceBookMetrics;
  readonly chapterCount: number;
  readonly totalWordCount: number;
  readonly hasBlueprint: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 参考书样章元信息（列表 / 详情内嵌，**不含正文**）。 */
export type ReferenceChapterMetaRecord = Omit<ReferenceChapterRecord, 'contentText'>;

/** 参考书样章完整记录（含正文，单章按需阅读使用）。 */
export interface ReferenceChapterRecord {
  readonly id: string;
  readonly referenceBookId: string;
  readonly chapterIndex: number;
  readonly title: string;
  readonly contentText: string;
  readonly wordCount: number;
  readonly createdAt: Date;
}

/** 新建参考书时附带的样章（字数由仓储用 `countNovelWords` 重算）。 */
export interface CreateReferenceChapterRecordInput {
  readonly title: string;
  readonly contentText: string;
}

/** 新建参考书的入参（章节目录与主表在同一次写入中完成）。 */
export interface CreateReferenceBookRecordInput {
  readonly title: string;
  readonly author: string;
  readonly platform: ReferencePlatform;
  readonly genre: string;
  readonly tags: readonly string[];
  readonly synopsis: string;
  readonly sourceType: ReferenceSourceType;
  readonly metrics: ReferenceBookMetrics;
  readonly chapters: readonly CreateReferenceChapterRecordInput[];
}

/** 批量书单导入条目（不携带样章，仅落主表与市场指标）。 */
export interface CreateCatalogReferenceBookRecordInput {
  readonly title: string;
  readonly author: string;
  readonly platform: ReferencePlatform;
  readonly genre: string;
  readonly tags: readonly string[];
  readonly synopsis: string;
  readonly metrics: ReferenceBookMetrics;
}

/** 参考书库列表筛选（关键字在书名 / 作者 / 标签 / 简介上模糊匹配）。 */
export interface ReferenceBookListFilter {
  readonly platform?: ReferencePlatform | undefined;
  readonly genre?: string | undefined;
  readonly q?: string | undefined;
  readonly hasBlueprint?: boolean | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/** 参考书库分页结果（`updatedAt DESC`）。 */
export interface ReferenceBookPage {
  readonly items: readonly ReferenceBookRecord[];
  readonly total: number;
}

/** 拆书蓝图领域记录（`blueprint` 已按共享契约归一）。 */
export interface ReferenceBlueprintRecord {
  readonly id: string;
  /** 原参考书已被删除时为 `null`，蓝图独立存活并可继续被绑定 */
  readonly referenceBookId: string | null;
  readonly title: string;
  readonly platformFlavor: ReferencePlatform;
  readonly genre: string;
  readonly summary: string;
  readonly blueprint: ReferenceBlueprintData;
  readonly analyzedChapters: number;
  readonly modelRef: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 新建拆书蓝图入参（`hasBlueprint` 由仓储同步回写参考书）。 */
export interface CreateReferenceBlueprintRecordInput {
  readonly referenceBookId: string | null;
  readonly title: string;
  readonly platformFlavor: ReferencePlatform;
  readonly genre: string;
  readonly summary: string;
  readonly blueprint: ReferenceBlueprintData;
  readonly analyzedChapters: number;
  readonly modelRef: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
}

/** 拆书蓝图更新补丁（仅允许人工可编辑字段）。 */
export type UpdateReferenceBlueprintRecordPatch = Partial<
  Pick<ReferenceBlueprintRecord, 'title' | 'platformFlavor' | 'genre' | 'summary' | 'blueprint'>
>;

/** 拆书蓝图列表筛选（关键字在标题 / 摘要 / 题材上模糊匹配）。 */
export interface ReferenceBlueprintListFilter {
  readonly platformFlavor?: ReferencePlatform | undefined;
  readonly referenceBookId?: string | undefined;
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/** 拆书蓝图分页结果（`updatedAt DESC`）。 */
export interface ReferenceBlueprintPage {
  readonly items: readonly ReferenceBlueprintRecord[];
  readonly total: number;
}

/** 作品 ↔ 拆书蓝图绑定记录。 */
export interface BookReferenceBindingRecord {
  readonly bookId: string;
  readonly blueprintId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * 参考书库仓储（参考书 / 样章 / 拆书蓝图 / 作品绑定）。
 *
 * 关键语义约定（Drizzle 与内存实现必须逐条对齐）：
 * - 删除参考书：级联清理样章，已生成的蓝图保留且 `referenceBookId` 置为 `null`；
 * - 删除蓝图：级联清理作品绑定，并重算原参考书的 `hasBlueprint`；
 * - 绑定 upsert 以 `bookId` 为主键，`blueprintId = null` 表示解绑；
 * - `findBoundBlueprintByBookId` 供章内 AI 与 Worker 读取唯一绑定蓝图。
 */
export interface ReferenceLibraryRepository {
  createBook(input: CreateReferenceBookRecordInput): Promise<ReferenceBookRecord>;
  /** 批量书单导入（`sourceType: 'catalog_csv'`，无样章），返回落库后的摘要记录。 */
  createCatalogBooks(
    items: readonly CreateCatalogReferenceBookRecordInput[],
  ): Promise<ReferenceBookRecord[]>;
  listBooks(filter: ReferenceBookListFilter): Promise<ReferenceBookPage>;
  findBookById(id: string): Promise<ReferenceBookRecord | null>;
  listChapters(referenceBookId: string): Promise<ReferenceChapterMetaRecord[]>;
  /** 读取单章正文；章节不属于目标参考书时返回 `null`。 */
  findChapter(referenceBookId: string, chapterId: string): Promise<ReferenceChapterRecord | null>;
  /** 删除参考书（级联样章）；不存在返回 false。 */
  deleteBook(id: string): Promise<boolean>;

  createBlueprint(input: CreateReferenceBlueprintRecordInput): Promise<ReferenceBlueprintRecord>;
  listBlueprints(filter: ReferenceBlueprintListFilter): Promise<ReferenceBlueprintPage>;
  listBlueprintsByBook(referenceBookId: string): Promise<ReferenceBlueprintRecord[]>;
  findBlueprintById(id: string): Promise<ReferenceBlueprintRecord | null>;
  updateBlueprint(
    id: string,
    patch: UpdateReferenceBlueprintRecordPatch,
  ): Promise<ReferenceBlueprintRecord | null>;
  deleteBlueprint(id: string): Promise<boolean>;

  /** 读取作品已绑定的拆书蓝图；未绑定 / 蓝图已删除返回 `null`。 */
  findBoundBlueprintByBookId(bookId: string): Promise<ReferenceBlueprintRecord | null>;
  findBinding(bookId: string): Promise<BookReferenceBindingRecord | null>;
  /** 绑定 / 切换作品蓝图（同一作品只保留一条绑定）。 */
  upsertBinding(bookId: string, blueprintId: string): Promise<BookReferenceBindingRecord>;
  /** 解绑作品蓝图；原本未绑定返回 false。 */
  deleteBinding(bookId: string): Promise<boolean>;
}

/* -------------------------------------------------------------------------- */
/*        Change 8：人物状态与伏笔追踪账本（story_ledger_entries）        */
/* -------------------------------------------------------------------------- */

/**
 * 账本条目领域记录（`(bookId, entryType, entityName)` 幂等唯一）。
 *
 * 关键语义：人工维护（`manual`）与记忆管家 AI 校准（`ai`）共用同一行，
 * 任何一次 upsert 都只更新最新状态 / 摘要 / 证据与最近出场章节。
 */
export interface StoryLedgerEntryRecord {
  readonly id: string;
  readonly bookId: string;
  readonly entryType: StoryLedgerEntryType;
  readonly entityName: string;
  readonly status: StoryLedgerStatus;
  readonly summary: string;
  readonly evidence: string;
  readonly lastChapterId: string | null;
  readonly lastChapterTitle: string;
  readonly source: StoryLedgerSource;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 账本列表筛选（`q` 在实体名称 / 摘要 / 证据上做大小写不敏感模糊匹配）。 */
export interface StoryLedgerListFilter {
  readonly entryType?: StoryLedgerEntryType | undefined;
  readonly status?: StoryLedgerStatus | undefined;
  readonly q?: string | undefined;
}

/** 幂等 upsert 入参（冲突键为 `(bookId, entryType, entityName)`）。 */
export interface UpsertStoryLedgerEntryRecordInput {
  readonly bookId: string;
  readonly entryType: StoryLedgerEntryType;
  readonly entityName: string;
  readonly status: StoryLedgerStatus;
  readonly summary: string;
  readonly evidence: string;
  readonly lastChapterId: string | null;
  readonly lastChapterTitle: string;
  readonly source: StoryLedgerSource;
}

/** 账本条目更新补丁（仅允许修改运行期状态类字段）。 */
export type UpdateStoryLedgerEntryRecordPatch = Partial<
  Pick<
    StoryLedgerEntryRecord,
    'status' | 'summary' | 'evidence' | 'lastChapterId' | 'lastChapterTitle'
  >
>;

/**
 * 账本仓储。
 *
 * 排序约定：`updatedAt DESC, entityName ASC`（最近变动的条目排最前，同名保持稳定）。
 */
export interface StoryLedgerRepository {
  listByBook(bookId: string, filter?: StoryLedgerListFilter): Promise<StoryLedgerEntryRecord[]>;
  findById(entryId: string): Promise<StoryLedgerEntryRecord | null>;
  /** 按 `(bookId, entryType, entityName)` 幂等写入，返回落盘后的记录。 */
  upsert(input: UpsertStoryLedgerEntryRecordInput): Promise<StoryLedgerEntryRecord>;
  /** 更新单条；条目不存在返回 null。 */
  update(
    entryId: string,
    patch: UpdateStoryLedgerEntryRecordPatch,
  ): Promise<StoryLedgerEntryRecord | null>;
  /** 删除成功返回 true，条目不存在返回 false。 */
  delete(entryId: string): Promise<boolean>;
}
