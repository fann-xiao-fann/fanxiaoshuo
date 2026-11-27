import { describe, expect, it } from 'vitest';
import {
  AGENT_ROLES,
  API_ERROR_CODES,
  API_PREFIX,
  AUTO_REVISION_INTERVAL_MS,
  BOOK_STATUSES,
  BOOK_STATUS_LABELS,
  CHAPTER_STATUSES,
  CHAPTER_STATUS_LABELS,
  DEFAULT_TARGET_CHAPTER_WORDS,
  EXPORT_FORMATS,
  JOB_RETRY_POLICY,
  MAX_CHAPTER_CONTENT_LENGTH,
  PAGINATION,
  PROVIDER_PROTOCOLS,
  QUEUE_NAMES,
  REDIS_CHANNELS,
  REDIS_KEYS,
  REVISION_SOURCES,
  REVISION_SOURCE_LABELS,
  SSE_EVENT_NAMES,
  USAGE_SCENES,
  WORKER_HEARTBEAT,
  agentRoleSchema,
  apiErrorSchema,
  bookDtoSchema,
  bookExportQuerySchema,
  bookListQuerySchema,
  bookTreeResponseSchema,
  chapterDetailDtoSchema,
  chapterRevisionSummarySchema,
  chapterSaveResponseSchema,
  countNovelWords,
  createBookSchema,
  createProviderSchema,
  healthResponseSchema,
  jobEventSchema,
  providerDtoSchema,
  restoreChapterRevisionResponseSchema,
  reorderChaptersSchema,
  reorderVolumesSchema,
  saveChapterContentSchema,
  updateBookSchema,
  usageLogStatusSchema,
  volumeDtoSchema,
} from '../index.js';
import {
  AI_APPLY_MODES,
  AI_STREAM_EVENT_NAMES,
  AI_WRITE_ACTIONS,
  DEFAULT_MAX_CONTEXT_TOKENS,
  KNOWLEDGE_CARD_CATEGORIES,
  MAX_RECALLED_CARDS,
  aiChapterStreamRequestSchema,
  aiContextPreviewRequestSchema,
  aiContextPreviewResponseSchema,
  aiStreamDeltaEventSchema,
  aiStreamDoneEventSchema,
  aiStreamErrorEventSchema,
  aiStreamStartEventSchema,
  applyAiChapterContentResponseSchema,
  applyAiChapterContentSchema,
  bookOutlineDtoSchema,
  chapterSummaryDtoSchema,
  createKnowledgeCardSchema,
  extractChapterSummaryResponseSchema,
  extractChapterSummarySchema,
  knowledgeCardDtoSchema,
  knowledgeCardListQuerySchema,
  knowledgeCardListResponseSchema,
  updateKnowledgeCardSchema,
  upsertBookOutlineSchema,
  upsertChapterSummarySchema,
} from '../index.js';
import {
  DEFAULT_WORKFLOW_MAX_COST_USD,
  DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS,
  DEFAULT_WORKFLOW_MIN_PASS_SCORE,
  MAX_WORKFLOW_CHAPTERS_PER_RUN,
  MAX_WORKFLOW_MAX_COST_USD,
  MAX_WORKFLOW_REWORK_ROUNDS,
  MIN_WORKFLOW_MAX_COST_USD,
  WORKFLOW_EVENT_TYPES,
  WORKFLOW_MODES,
  WORKFLOW_MODE_LABELS,
  WORKFLOW_PAUSE_REASONS,
  WORKFLOW_PAUSE_REASON_LABELS,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STATUS_LABELS,
  WORKFLOW_SSE_EVENT_NAMES,
  WORKFLOW_STATUS_TO_EVENT_TYPE,
  WORKFLOW_STEP_STAGES,
  WORKFLOW_STEP_STATUSES,
  WORKFLOW_STEP_STATUS_LABELS,
  WORKFLOW_STEP_STAGE_LABELS,
  WORKFLOW_TERMINAL_STATUSES,
  autoCreateChaptersConfigSchema,
  createWorkflowRunSchema,
  isWorkflowTerminalStatus,
  resumeWorkflowRunSchema,
  workflowEventSchema,
  workflowEventTypeSchema,
  workflowJobPayloadSchema,
  workflowModeSchema,
  workflowPauseReasonSchema,
  workflowRunConfigSchema,
  workflowRunDetailDtoSchema,
  workflowRunListQuerySchema,
  workflowRunListResponseSchema,
  workflowRunStatusSchema,
  workflowRunSummaryDtoSchema,
  workflowStepDtoSchema,
  workflowStepStageSchema,
  workflowStepStatusSchema,
} from '../index.js';
import {
  DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_CATALOG_BATCH,
  MAX_REFERENCE_CHAPTERS_PER_IMPORT,
  MAX_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_TEXT_BYTES,
  REFERENCE_PLATFORMS,
  REFERENCE_PLATFORM_LABELS,
  REFERENCE_SOURCE_TYPES,
  REFERENCE_SOURCE_TYPE_LABELS,
  TOOLBOX_CATEGORIES,
  TOOLBOX_CATEGORY_LABELS,
  TOOLBOX_OUTLINE_FIELDS,
  TOOLBOX_RUN_STATUSES,
  TOOLBOX_TOOL_DEFINITIONS,
  TOOLBOX_TOOL_IDS,
  USAGE_SCENE_LABELS,
  applyToolboxCardRequestSchema,
  applyToolboxOutlineRequestSchema,
  bookReferenceBindingResponseSchema,
  createReferenceBookSchema,
  deconstructReferenceBookSchema,
  getToolboxToolDefinition,
  importReferenceCatalogSchema,
  importReferenceEpubSchema,
  importReferenceTextSchema,
  normalizeReferencePlatform,
  parseReferenceCatalogCsv,
  referenceBlueprintDataSchema,
  referenceBlueprintDtoSchema,
  referenceBookDetailSchema,
  referenceBookListQuerySchema,
  referenceBookSummarySchema,
  runToolboxRequestSchema,
  splitReferenceTextChapters,
  toolboxOutputSchema,
  toolboxRunDetailSchema,
  toolboxRunListQuerySchema,
  toolboxRunListResponseSchema,
  toolboxRunSummarySchema,
  toolboxToolDefinitionSchema,
  toolboxToolsResponseSchema,
  updateBookReferenceBindingSchema,
  updateReferenceBlueprintSchema,
  validateToolboxInputs,
} from '../index.js';
import {
  API_ERROR_HTTP_STATUS,
  DEFAULT_AI_CLICHE_PATTERNS,
  DEFAULT_WORKFLOW_SEGMENT_COUNT,
  MAX_WORKFLOW_SEGMENT_COUNT,
  MIN_WORKFLOW_SEGMENT_COUNT,
  WORKFLOW_TEMPLATES,
  WORKFLOW_TEMPLATE_DEFINITIONS,
  WORKFLOW_TEMPLATE_LABELS,
  approveWorkflowRunSchema,
  chapterBlueprintSchema,
  getWorkflowTemplateDefinition,
  scanAiCliches,
  updateWorkflowStepBlueprintSchema,
  workflowAuditDimensionsSchema,
  workflowAuditReportSchema,
  workflowDeslopReportSchema,
  workflowTemplateDefinitionSchema,
  workflowTemplateSchema,
  workflowTemplatesResponseSchema,
} from '../index.js';
import {
  MODEL_KINDS,
  MODEL_KIND_LABELS,
  STORY_LEDGER_ENTRY_TYPES,
  STORY_LEDGER_ENTRY_TYPE_LABELS,
  STORY_LEDGER_SOURCES,
  STORY_LEDGER_STATUSES,
  STORY_LEDGER_STATUS_LABELS,
  WORKFLOW_AUDIT_DIMENSION_LABELS,
  bookMemoryStatusResponseSchema,
  createStoryLedgerEntrySchema,
  isActiveStoryLedgerStatus,
  modelKindSchema,
  reconcileChapterLedgerResponseSchema,
  reconcileChapterLedgerSchema,
  reindexBookMemoryResponseSchema,
  reindexBookMemorySchema,
  semanticMemoryHitKindSchema,
  semanticMemorySearchHitSchema,
  semanticMemorySearchResponseSchema,
  semanticMemorySearchSchema,
  storyLedgerEntryDtoSchema,
  storyLedgerEntryTypeSchema,
  storyLedgerListQuerySchema,
  storyLedgerListResponseSchema,
  storyLedgerSourceSchema,
  storyLedgerStatusSchema,
  updateStoryLedgerEntrySchema,
} from '../index.js';

describe('barrel 导出（前后端 / Worker 统一入口）', () => {
  it('导出全部契约常量与 schema', () => {
    expect(AGENT_ROLES).toHaveLength(4);
    expect(PROVIDER_PROTOCOLS).toHaveLength(4);
    expect(Object.keys(API_ERROR_CODES).length).toBeGreaterThan(10);
    expect(agentRoleSchema.safeParse('showrunner').success).toBe(true);
    expect(createProviderSchema).toBeDefined();
    expect(providerDtoSchema).toBeDefined();
    expect(usageLogStatusSchema).toBeDefined();
    expect(healthResponseSchema).toBeDefined();
    expect(jobEventSchema).toBeDefined();
    expect(apiErrorSchema).toBeDefined();
  });
});

describe('Change 2 书库 / 编辑器契约 barrel 导出', () => {
  it('导出书籍、卷章、快照与导出相关枚举', () => {
    expect(BOOK_STATUSES).toHaveLength(4);
    expect(CHAPTER_STATUSES).toHaveLength(4);
    expect(REVISION_SOURCES).toHaveLength(4);
    expect(EXPORT_FORMATS).toHaveLength(4);
    expect(BOOK_STATUS_LABELS.ongoing).toBe('连载中');
    expect(CHAPTER_STATUS_LABELS.final).toBe('定稿');
    expect(REVISION_SOURCE_LABELS.restore).toBe('回滚备份');
  });

  it('导出书库运行常量', () => {
    expect(AUTO_REVISION_INTERVAL_MS).toBe(300_000);
    expect(MAX_CHAPTER_CONTENT_LENGTH).toBe(500_000);
    expect(DEFAULT_TARGET_CHAPTER_WORDS).toBe(3000);
  });

  it('导出全部新增 Zod Schema', () => {
    expect(bookDtoSchema).toBeDefined();
    expect(bookListQuerySchema).toBeDefined();
    expect(bookTreeResponseSchema).toBeDefined();
    expect(createBookSchema).toBeDefined();
    expect(updateBookSchema).toBeDefined();
    expect(volumeDtoSchema).toBeDefined();
    expect(reorderVolumesSchema).toBeDefined();
    expect(chapterDetailDtoSchema).toBeDefined();
    expect(reorderChaptersSchema).toBeDefined();
    expect(saveChapterContentSchema).toBeDefined();
    expect(chapterSaveResponseSchema).toBeDefined();
    expect(chapterRevisionSummarySchema).toBeDefined();
    expect(restoreChapterRevisionResponseSchema).toBeDefined();
    expect(bookExportQuerySchema).toBeDefined();
  });

  it('导出前后端共用字数统计函数', () => {
    expect(countNovelWords('你好 world')).toBe(3);
  });
});

describe('运行期常量契约', () => {
  it('REST 前缀统一为 /api/v1', () => {
    expect(API_PREFIX).toBe('/api/v1');
  });

  it('队列名与设计文档一致', () => {
    expect(QUEUE_NAMES.runtimeSmoke).toBe('runtime-smoke');
    expect(new Set(Object.values(QUEUE_NAMES)).size).toBe(Object.values(QUEUE_NAMES).length);
  });

  it('Redis 心跳键 / 事件频道与设计文档一致', () => {
    expect(REDIS_KEYS.workerHeartbeat).toBe('fanxiaoshuo:worker:heartbeat');
    expect(REDIS_CHANNELS.jobEvents).toBe('fanxiaoshuo:events:jobs');
    expect(REDIS_CHANNELS.workflowEvents).toBe('fanxiaoshuo:events:workflows');
  });

  it('Worker 心跳 TTL 必须大于上报间隔（避免误判离线）', () => {
    expect(WORKER_HEARTBEAT.ttlSeconds * 1000).toBeGreaterThan(WORKER_HEARTBEAT.intervalMs);
  });

  it('重试策略固定为 3 次指数退避', () => {
    expect(JOB_RETRY_POLICY.attempts).toBe(3);
    expect(JOB_RETRY_POLICY.backoff.type).toBe('exponential');
    expect(JOB_RETRY_POLICY.backoff.delay).toBeGreaterThan(0);
  });

  it('分页上限为 100，默认值合法', () => {
    expect(PAGINATION.defaultPage).toBe(1);
    expect(PAGINATION.defaultPageSize).toBeLessThanOrEqual(PAGINATION.maxPageSize);
    expect(PAGINATION.maxPageSize).toBe(100);
  });

  it('用量场景覆盖测通与冒烟任务', () => {
    expect(USAGE_SCENES.connectivityTest).toBe('connectivity-test');
    expect(USAGE_SCENES.smokeJob).toBe('smoke-job');
    expect(USAGE_SCENES.outlinePlan).toBe('outline-plan');
    expect(USAGE_SCENES.chapterWrite).toBe('chapter-write');
    expect(USAGE_SCENES.chapterReview).toBe('chapter-review');
    expect(USAGE_SCENES.loreExtract).toBe('lore-extract');
  });

  it('SSE 帧名可供前端 EventSource 复用', () => {
    expect(SSE_EVENT_NAMES.jobEvent).toBe('job-event');
  });
});

describe('Change 3 设定集 / AI 写作契约 barrel 导出', () => {
  it('导出 Book Bible 领域枚举与上下文预算常量', () => {
    expect(KNOWLEDGE_CARD_CATEGORIES).toHaveLength(6);
    expect(AI_WRITE_ACTIONS).toHaveLength(4);
    expect(AI_APPLY_MODES).toHaveLength(3);
    expect(AI_STREAM_EVENT_NAMES.delta).toBe('delta');
    expect(DEFAULT_MAX_CONTEXT_TOKENS).toBe(8_000);
    expect(MAX_RECALLED_CARDS).toBe(8);
  });

  it('导出 Book Bible 与 AI 写作全部 Zod Schema', () => {
    expect(bookOutlineDtoSchema).toBeDefined();
    expect(upsertBookOutlineSchema).toBeDefined();
    expect(knowledgeCardDtoSchema).toBeDefined();
    expect(knowledgeCardListQuerySchema).toBeDefined();
    expect(knowledgeCardListResponseSchema).toBeDefined();
    expect(createKnowledgeCardSchema).toBeDefined();
    expect(updateKnowledgeCardSchema).toBeDefined();
    expect(chapterSummaryDtoSchema).toBeDefined();
    expect(upsertChapterSummarySchema).toBeDefined();
    expect(extractChapterSummarySchema).toBeDefined();
    expect(extractChapterSummaryResponseSchema).toBeDefined();
    expect(aiContextPreviewRequestSchema).toBeDefined();
    expect(aiContextPreviewResponseSchema).toBeDefined();
    expect(aiChapterStreamRequestSchema).toBeDefined();
    expect(aiStreamStartEventSchema).toBeDefined();
    expect(aiStreamDeltaEventSchema).toBeDefined();
    expect(aiStreamDoneEventSchema).toBeDefined();
    expect(aiStreamErrorEventSchema).toBeDefined();
    expect(applyAiChapterContentSchema).toBeDefined();
    expect(applyAiChapterContentResponseSchema).toBeDefined();
  });
});

describe('Change 4 批量流水线契约 barrel 导出', () => {
  it('导出批量流水线领域枚举与中文展示名', () => {
    expect(WORKFLOW_MODES).toHaveLength(3);
    expect(WORKFLOW_RUN_STATUSES).toHaveLength(7);
    expect(WORKFLOW_TERMINAL_STATUSES).toHaveLength(3);
    expect(WORKFLOW_STEP_STATUSES).toHaveLength(5);
    expect(WORKFLOW_STEP_STAGES).toHaveLength(13);
    expect(WORKFLOW_PAUSE_REASONS).toHaveLength(2);
    expect(WORKFLOW_EVENT_TYPES).toHaveLength(8);

    expect(WORKFLOW_MODE_LABELS.full_pipeline).toBe('全链路生产');
    expect(WORKFLOW_RUN_STATUS_LABELS.paused).toBe('已暂停');
    expect(WORKFLOW_STEP_STATUS_LABELS.skipped).toBe('已跳过');
    expect(WORKFLOW_STEP_STAGE_LABELS.reworking).toBe('按意见返工');
    expect(WORKFLOW_PAUSE_REASON_LABELS.BUDGET_EXCEEDED).toBe('触及预算上限');
    expect(WORKFLOW_SSE_EVENT_NAMES.workflowEvent).toBe('workflow-event');
    expect(WORKFLOW_STATUS_TO_EVENT_TYPE.paused).toBe('workflow.paused');
    expect(isWorkflowTerminalStatus('cancelled')).toBe(true);
    expect(isWorkflowTerminalStatus('running')).toBe(false);
  });

  it('导出预算与返工运行常量', () => {
    expect(DEFAULT_WORKFLOW_MIN_PASS_SCORE).toBe(75);
    expect(DEFAULT_WORKFLOW_MAX_REWORK_ROUNDS).toBe(1);
    expect(MAX_WORKFLOW_REWORK_ROUNDS).toBe(3);
    expect(DEFAULT_WORKFLOW_MAX_COST_USD).toBe(5);
    expect(MIN_WORKFLOW_MAX_COST_USD).toBe(0.0001);
    expect(MAX_WORKFLOW_MAX_COST_USD).toBe(500);
    expect(MAX_WORKFLOW_CHAPTERS_PER_RUN).toBe(50);
  });

  it('导出批量流水线全部 Zod Schema', () => {
    expect(workflowModeSchema).toBeDefined();
    expect(workflowRunStatusSchema).toBeDefined();
    expect(workflowStepStatusSchema).toBeDefined();
    expect(workflowStepStageSchema).toBeDefined();
    expect(workflowPauseReasonSchema).toBeDefined();
    expect(workflowEventTypeSchema).toBeDefined();
    expect(autoCreateChaptersConfigSchema).toBeDefined();
    expect(workflowRunConfigSchema).toBeDefined();
    expect(createWorkflowRunSchema).toBeDefined();
    expect(resumeWorkflowRunSchema).toBeDefined();
    expect(workflowStepDtoSchema).toBeDefined();
    expect(workflowRunSummaryDtoSchema).toBeDefined();
    expect(workflowRunDetailDtoSchema).toBeDefined();
    expect(workflowRunListQuerySchema).toBeDefined();
    expect(workflowRunListResponseSchema).toBeDefined();
    expect(workflowJobPayloadSchema).toBeDefined();
    expect(workflowEventSchema).toBeDefined();
  });
});

describe('Change 5 创作工具盒契约 barrel 导出', () => {
  it('导出创作工具盒领域枚举与中文展示名', () => {
    expect(TOOLBOX_CATEGORIES).toHaveLength(3);
    expect(TOOLBOX_TOOL_IDS).toHaveLength(6);
    expect(TOOLBOX_RUN_STATUSES).toEqual(['completed', 'failed']);
    expect(TOOLBOX_OUTLINE_FIELDS).toHaveLength(4);
    expect(TOOLBOX_CATEGORY_LABELS.planning).toBe('立项策划');
    expect(TOOLBOX_TOOL_DEFINITIONS).toHaveLength(6);
  });

  it('导出全部创作工具盒 Zod Schema 与查询函数', () => {
    expect(toolboxToolDefinitionSchema).toBeDefined();
    expect(toolboxToolsResponseSchema).toBeDefined();
    expect(toolboxOutputSchema).toBeDefined();
    expect(runToolboxRequestSchema).toBeDefined();
    expect(toolboxRunSummarySchema).toBeDefined();
    expect(toolboxRunDetailSchema).toBeDefined();
    expect(toolboxRunListQuerySchema).toBeDefined();
    expect(toolboxRunListResponseSchema).toBeDefined();
    expect(applyToolboxCardRequestSchema).toBeDefined();
    expect(applyToolboxOutlineRequestSchema).toBeDefined();
    expect(getToolboxToolDefinition('book-pitch')?.id).toBe('book-pitch');
    expect(validateToolboxInputs('book-pitch', {}).ok).toBe(false);
  });

  it('全量 12 个用量场景标签可从 barrel 直接复用', () => {
    expect(Object.keys(USAGE_SCENE_LABELS)).toHaveLength(12);
    expect(USAGE_SCENES.toolboxRun).toBe('toolbox-run');
    expect(USAGE_SCENE_LABELS['toolbox-run']).toBe('创作工具盒');
    expect(USAGE_SCENES.bookDeconstruct).toBe('book-deconstruct');
    expect(USAGE_SCENE_LABELS['book-deconstruct']).toBe('AI 拆书');
    expect(USAGE_SCENES.chapterDeslop).toBe('chapter-deslop');
    expect(USAGE_SCENE_LABELS['chapter-deslop']).toBe('去 AI 味精修');
  });
});

describe('Change 6 参考书库契约 barrel 导出', () => {
  it('导出参考书库领域枚举与中文展示名', () => {
    expect(REFERENCE_PLATFORMS).toHaveLength(5);
    expect(REFERENCE_SOURCE_TYPES).toHaveLength(4);
    expect(REFERENCE_PLATFORM_LABELS.fanqie).toBe('番茄风味');
    expect(REFERENCE_SOURCE_TYPE_LABELS.catalog_csv).toBe('书单导入');
  });

  it('导出参考书库安全上限常量', () => {
    expect(MAX_REFERENCE_CHAPTERS_PER_IMPORT).toBe(200);
    expect(MAX_REFERENCE_CATALOG_BATCH).toBe(100);
    expect(MAX_REFERENCE_DECONSTRUCT_CHAPTERS).toBe(5);
    expect(DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS).toBe(3);
    expect(MAX_REFERENCE_TEXT_BYTES).toBe(4 * 1024 * 1024);
  });

  it('导出全部参考书库 Zod Schema', () => {
    expect(referenceBookSummarySchema).toBeDefined();
    expect(referenceBookDetailSchema).toBeDefined();
    expect(referenceBookListQuerySchema).toBeDefined();
    expect(referenceBlueprintDataSchema).toBeDefined();
    expect(referenceBlueprintDtoSchema).toBeDefined();
    expect(createReferenceBookSchema).toBeDefined();
    expect(importReferenceTextSchema).toBeDefined();
    expect(importReferenceEpubSchema).toBeDefined();
    expect(importReferenceCatalogSchema).toBeDefined();
    expect(deconstructReferenceBookSchema).toBeDefined();
    expect(updateReferenceBlueprintSchema).toBeDefined();
    expect(bookReferenceBindingResponseSchema).toBeDefined();
    expect(updateBookReferenceBindingSchema).toBeDefined();
  });

  it('导出纯函数解析工具', () => {
    expect(normalizeReferencePlatform('番茄小说')).toBe('fanqie');
    expect(splitReferenceTextChapters('第一章 风起\n正文')).toHaveLength(1);
    expect(parseReferenceCatalogCsv('书名\n某书').ok).toBe(true);
  });
});

describe('Change 7 工作流模板 / 去 AI 味契约 barrel 导出', () => {
  it('导出 5 套模板声明式目录与查询函数', () => {
    expect(WORKFLOW_TEMPLATES).toHaveLength(5);
    expect(WORKFLOW_TEMPLATE_DEFINITIONS).toHaveLength(5);
    expect(WORKFLOW_TEMPLATE_LABELS['blueprint_hitl']).toBe('蓝图人审协同流');
    expect(WORKFLOW_TEMPLATE_LABELS['deep_audit']).toBe('深度四阶质检流');
    expect(getWorkflowTemplateDefinition('viral_deslop').enablesDeslopByDefault).toBe(true);
    expect(workflowTemplateSchema.safeParse('deconstruct_imitate').success).toBe(true);

    expect(DEFAULT_WORKFLOW_SEGMENT_COUNT).toBe(3);
    expect(MIN_WORKFLOW_SEGMENT_COUNT).toBe(2);
    expect(MAX_WORKFLOW_SEGMENT_COUNT).toBe(4);
  });

  it('导出模板 / 蓝图 / 去味报告与 HITL 请求 Schema', () => {
    expect(workflowTemplateDefinitionSchema).toBeDefined();
    expect(workflowTemplatesResponseSchema).toBeDefined();
    expect(chapterBlueprintSchema).toBeDefined();
    expect(workflowDeslopReportSchema).toBeDefined();
    expect(updateWorkflowStepBlueprintSchema).toBeDefined();
    expect(approveWorkflowRunSchema).toBeDefined();
    expect(API_ERROR_HTTP_STATUS.REFERENCE_BLUEPRINT_REQUIRED).toBe(409);
  });

  it('导出确定性 AI 套话扫描器', () => {
    expect(DEFAULT_AI_CLICHE_PATTERNS.length).toBeGreaterThanOrEqual(36);
    const result = scanAiCliches('他不由得深吸一口气，空气中弥漫着诡异。');
    expect(result.totalMatches).toBeGreaterThan(0);
    expect(result.aiFlavorScore).toBeLessThan(100);
    expect(scanAiCliches('').aiFlavorScore).toBe(100);
  });
});

describe('Change 8 语义记忆 / 账本 / 深度质检契约 barrel 导出', () => {
  it('导出新增用量场景、错误码与模型能力分类', () => {
    expect(USAGE_SCENES.memoryEmbed).toBe('memory-embed');
    expect(USAGE_SCENES.chapterEdit).toBe('chapter-edit');
    expect(USAGE_SCENES.memoryReconcile).toBe('memory-reconcile');
    expect(USAGE_SCENE_LABELS['memory-embed']).toBe('语义向量化');
    expect(USAGE_SCENE_LABELS['chapter-edit']).toBe('深度编辑精修');
    expect(USAGE_SCENE_LABELS['memory-reconcile']).toBe('长文记忆校准');

    expect(API_ERROR_HTTP_STATUS.EMBEDDING_MODEL_NOT_CONFIGURED).toBe(409);
    expect(API_ERROR_HTTP_STATUS.STORY_LEDGER_ENTRY_NOT_FOUND).toBe(404);

    expect(MODEL_KINDS).toEqual(['chat', 'embedding']);
    expect(MODEL_KIND_LABELS.embedding).toBe('语义向量模型');
    expect(modelKindSchema.safeParse('embedding').success).toBe(true);
  });

  it('导出账本枚举 / 标签 / 辅助函数与 CRUD Schema', () => {
    expect(STORY_LEDGER_ENTRY_TYPES).toHaveLength(3);
    expect(STORY_LEDGER_STATUSES).toHaveLength(5);
    expect(STORY_LEDGER_SOURCES).toHaveLength(2);
    expect(STORY_LEDGER_ENTRY_TYPE_LABELS.foreshadowing).toBe('伏笔线索');
    expect(STORY_LEDGER_STATUS_LABELS.progressed).toBe('推进中');
    expect(isActiveStoryLedgerStatus('progressed')).toBe(true);
    expect(isActiveStoryLedgerStatus('resolved')).toBe(false);

    expect(storyLedgerEntryTypeSchema.safeParse('character_state').success).toBe(true);
    expect(storyLedgerStatusSchema.safeParse('abandoned').success).toBe(true);
    expect(storyLedgerSourceSchema.safeParse('ai').success).toBe(true);

    expect(storyLedgerEntryDtoSchema).toBeDefined();
    expect(storyLedgerListQuerySchema).toBeDefined();
    expect(storyLedgerListResponseSchema).toBeDefined();
    expect(createStoryLedgerEntrySchema).toBeDefined();
    expect(updateStoryLedgerEntrySchema).toBeDefined();
    expect(reconcileChapterLedgerSchema).toBeDefined();
    expect(reconcileChapterLedgerResponseSchema).toBeDefined();
  });

  it('导出语义记忆索引与混合检索 Schema', () => {
    expect(bookMemoryStatusResponseSchema).toBeDefined();
    expect(reindexBookMemorySchema).toBeDefined();
    expect(reindexBookMemoryResponseSchema).toBeDefined();
    expect(semanticMemorySearchSchema).toBeDefined();
    expect(semanticMemoryHitKindSchema.safeParse('ledger').success).toBe(true);
    expect(semanticMemorySearchHitSchema).toBeDefined();
    expect(semanticMemorySearchResponseSchema).toBeDefined();
  });

  it('导出五维审校 Schema 与中文维度标签', () => {
    expect(workflowAuditDimensionsSchema).toBeDefined();
    expect(workflowAuditReportSchema).toBeDefined();
    expect(WORKFLOW_AUDIT_DIMENSION_LABELS.proseQuality).toBe('文笔质感');
    expect(Object.keys(WORKFLOW_AUDIT_DIMENSION_LABELS)).toHaveLength(5);
  });

  it('chapterSummaryDtoSchema 为旧 payload 补齐向量元数据默认值', () => {
    const parsed = chapterSummaryDtoSchema.parse({
      chapterId: '11111111-1111-4111-8111-111111111111',
      bookId: '22222222-2222-4222-8222-222222222222',
      outline: '',
      summary: '主角在大比中胜出。',
      keyEvents: [],
      charactersPresent: [],
      source: 'manual',
      updatedAt: null,
    });
    expect(parsed.hasEmbedding).toBe(false);
    expect(parsed.embeddingModelRef).toBeNull();
  });
});
