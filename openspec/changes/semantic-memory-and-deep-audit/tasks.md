# Tasks: semantic-memory-and-deep-audit

> 执行依赖与并行说明：
> - **Wave 1**（任务组 1，`[shared]`）先行锁定全部新常量、错误码、账本/语义记忆/五维质检/平台导出 Schema 并合入 `main`。
> - **Wave 2**（任务组 2 `[agents]` 与任务组 3 `[web]`）在 Wave 1 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 3**（任务组 4 `[server]` 与任务组 5 `[worker]`）在 Wave 2 的 `[agents]` 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 4**（任务组 6，集成验收）合流全仓验证、真实 Docker PostgreSQL 幂等迁移（`0007_*.sql`）、真实 Server + Worker + Redis + PG(pgvector) + Mock OpenAI(`/v1/embeddings` + `/v1/chat/completions`) + Vite 端到端冒烟验证并更新文档。

## 1. 共享契约：Embedding 模型能力、账本、五维质检与平台导出（Wave 1 · 串行先行）

- [x] 1.1 `[shared]` 扩展 `packages/shared/src/constants/runtime.ts`（新增 `USAGE_SCENES.memoryEmbed` / `chapterEdit` / `memoryReconcile` 及中文标签，共 12 项）、`packages/shared/src/errors.ts`（新增 `EMBEDDING_MODEL_NOT_CONFIGURED` 409 与 `STORY_LEDGER_ENTRY_NOT_FOUND` 404）、`packages/shared/src/constants/books.ts`（`EXPORT_FORMATS` 扩展为 `txt` / `md` / `fanqie` / `qidian` 及对应元信息）与 `packages/shared/src/constants/workflows.ts`（新增第 5 套模板 `deep_audit` 与阶段 `editing` / `reconciling`）。
- [x] 1.2 `[shared]` 扩展 `packages/shared/src/schemas/model.ts`（新增 `MODEL_KINDS` / `modelKindSchema` / `modelKind` 字段默认 `'chat'`）、`packages/shared/src/schemas/workflow.ts`（新增 `workflowAuditDimensionsSchema` / `workflowAuditReportSchema` 与 `workflowStepDtoSchema.auditReport`）、`packages/shared/src/schemas/book-bible.ts`（在 `chapterSummaryDtoSchema` 可选暴露 `hasEmbedding`），新增 `packages/shared/src/schemas/memory.ts`（人物状态与伏笔账本 CRUD/校准 Schema、语义索引状态/重建/混合检索 Schema），从 `packages/shared/src/index.ts` 导出并补齐单元测试。

## 2. AI 管道：Embedding 网关、混合语义召回与深度四阶工作流（Wave 2 · 可与任务组 3 并行）

- [x] 2.1 `[agents]` 扩展 `packages/agents/src/gateway/provider-factory.ts`（新增 `createEmbeddingModel`）、`packages/agents/src/gateway/types.ts` 与 `packages/agents/src/gateway/model-gateway.ts`（新增 `embedText` / `embedMany` 与 `testEmbeddingConnectivity`，全链路计量 `memory-embed`、预算熔断、超时与密钥脱敏），补齐单元测试。
- [x] 2.2 `[agents]` 扩展 `packages/agents/src/context/context-assembler.ts`（新增 `storyLedger` 输入与 `story-ledger` 分段及预算裁剪，支持结合 `queryEmbedding` 提升语义相关前序摘要与设定卡召回），新增 `packages/agents/src/prompts/deep-audit.ts`（编辑精修 Prompt、五维审校 Prompt + 容错解析 `parseDeepAuditReview`、记忆管家账本校准 Prompt + 容错解析 `parseLedgerReconciliation`），升级 `packages/agents/src/workflows/batch-chapter-workflow.ts` 完整实现第 5 套模板 `deep_audit` 四阶段闭环与预算安全断点，补齐单元测试。

## 3. 前端工作台：Embedding 模型、账本与语义记忆面板、五维质检与平台导出（Wave 2 · 可与任务组 2 并行）

- [x] 3.1 `[web]` 升级 `apps/web/src/views/ModelsView.vue` 与模型 API/表单（支持 `modelKind: 'chat' | 'embedding'` 创建/编辑、向量模型标签与一键测通反馈），升级写作工作区导出菜单（`BookWorkspaceView.vue` / `WorkspaceTreePanel.vue` / `apps/web/src/api/books.ts`）支持 `txt` / `md` / `fanqie` / `qidian` 4 种导出格式。
- [x] 3.2 `[web]` 新增 `apps/web/src/api/memory.ts`、`apps/web/src/stores/memory.ts`（附 Store 单元测试）与 `apps/web/src/components/workspace/StoryLedgerPanel.vue`，挂载至 `WorkspaceAssistantPanel.vue` 第 4 标签页「账本与记忆」（人物状态/伏笔筛选与 CRUD、从当前章 AI 校准账本、向量索引覆盖率与一键重建、语义搜索调试）；升级 `/workflows` 组件（`CreateWorkflowModal.vue`、`WorkflowRunDetail.vue`、`WorkflowsView.vue`）支持第 5 套模板 `deep_audit`、`editing`/`reconciling` 阶段徽标与逐章五维审校评分卡，确保 `typecheck` / `test` / `build` 全绿。

## 4. 服务端增量迁移、语义记忆接口、账本 CRUD 与平台导出（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 5 并行）

- [x] 4.1 `[server]` 更新 `apps/server/src/db/schema.ts`（`llm_models.model_kind`、`chapter_summaries.embedding`/`embedding_model_ref`、`workflow_steps.audit_report_json`、新增第 19 张表 `story_ledger_entries`），运行 `drizzle-kit generate` 生成 `0007_*.sql` 并更新 `migration.test.ts`；新增 `StoryLedgerRepository`（Drizzle + 内存实现）并更新模型/设定卡/章节摘要/工作流仓储与 DTO 映射。
- [x] 4.2 `[server]` 升级 `apps/server/src/routes/models.ts`（支持 `modelKind` 与 `embedding` 模型测通）、新增 `apps/server/src/routes/memory.ts`（`/books/:bookId/memory/status|reindex|search`、`/books/:bookId/ledger*`、`/chapters/:chapterId/ledger/reconcile`）、升级 `apps/server/src/routes/chapter-ai.ts`（自动注入账本与可选语义向量召回，无 Embedding 模型时静默降级）、升级 `apps/server/src/routes/workflows.ts`（支持 `deep_audit` 模板与默认审稿/摘要归一）与 `apps/server/src/export/book-export.ts`（实现 `fanqie` / `qidian` 规范排版导出），补齐 `app.inject()` 与导出单元测试。

## 5. Worker 深度质检四阶落盘、账本自动校准与向量刷新（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 4 并行）

- [x] 5.1 `[worker]` 扩展 `apps/worker/src/db/workflow-repository.ts`、`apps/worker/src/db/model-repository.ts` 与 `apps/worker/src/jobs/workflow-job.ts`：加载作品 `story_ledger_entries` 与可选默认启用 Embedding 模型、在单章执行前尽力计算 `queryEmbedding`（失败优雅降级）、在 `deep_audit` 执行后将 `audit_report_json` 落盘、原子 upsert MemoryManager 产出的账本增量，并在存在 Embedding 模型时刷新 `chapter_summaries.embedding`，补齐单元测试确保 `typecheck` / `test` / `build` 全绿。

## 6. 全仓集成验收与文档更新（Wave 4 · 集成检查）

- [x] 6.1 `[shared][agents][server][worker][web]` 合流所有分支并清理 Worktree，执行跨包缝隙审计（校验 Server Drizzle `0007_*.sql`、Worker 原生 `pg` SQL、Agents `ModelGateway.embed*` / `deep_audit` 与前端 API 100% 一致），运行 `pnpm typecheck`、`pnpm test`、`pnpm build` 与真实 Docker PostgreSQL 幂等迁移 `pnpm db:migrate` x2。
- [x] 6.2 `[server][worker][web]` 启动本地 Mock OpenAI 兼容服务器（同时支持 `/v1/chat/completions` 与 `/v1/embeddings`）+ 真实 Fastify Server + 真实 BullMQ Worker + 真实 Docker PostgreSQL(pgvector)/Redis + Vite 前端，执行端到端冒烟验证（注册并测通 Embedding 模型 → 重建设定卡/摘要 pgvector 向量索引并校验无关键词重叠时的语义召回 → 手动新增伏笔 + AI 校准自动推进状态 + 验证章内上下文 `story-ledger` 注入 → 跑通 `deep_audit` 四阶段全链路验证 `editing`/`reconciling` SSE、五维报告落盘与账本自动更新 → 验证 `fanqie` / `qidian` 排版导出格式与下载头 → 清理全部测试数据零污染），更新 `README.md`。

## Workflow follow-up

- Run `/openspec-verify-change` to verify implementation against all Change 8 specs and design requirements.
- Archive the change after user review and approval.
