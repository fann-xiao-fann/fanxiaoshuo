# Change Proposal: `semantic-memory-and-deep-audit`

## Why

完成 Change 6（合规参考书库与拆书蓝图）和 Change 7（多流派工作流模板与 HITL 人审门禁）后，「梵小说」已经具备拆书仿写、蓝图人审与去 AI 味能力；但在百万字级长篇连载中，仍有四个影响长期一致性与交付效率的关键短板：

1. **pgvector 向量列尚未激活**：`knowledge_cards.embedding` 在 Change 3 已建列、`card-recall.ts` 已预留余弦相似度加权接口，但模型网关缺少 Embedding 统一入口、模型目录尚未区分 `chat` / `embedding` 能力，用户也无法对全书设定卡与章节摘要建立语义索引并实时语义检索。
2. **缺少动态「人物状态与伏笔账本」**：设定卡适合静态百科，但长篇写到 50–300 章时，主角当前位置/伤势/修为变化与「已埋设 / 推进中 / 已回收」伏笔链条需要结构化动态账本持续校准，并自动回注后续章节上下文。
3. **缺少 OpenNovel 风格的四阶段深度质检工作流**：现有 `standard` 模板在成文后仅做单维审稿，缺乏「执笔成文 → 编辑精修（`editing`）→ 五维结构化审校（一致性/节奏/人物口吻/钩子强度/文笔质感）+ 定向返工 → 记忆管家自动校准账本与刷新摘要向量（`reconciling`）」的深度闭环。
4. **整本导出尚未覆盖网文平台排版规范**：目前仅支持基础 `txt` / `md`，投稿番茄小说或起点中文网前仍需人工整理章节标题、全角段首缩进与空行格式。

## What Changes

1. **共享契约（`packages/shared`）**：
   - 模型目录新增 `modelKind`（`'chat' | 'embedding'`，默认 `'chat'` 向后兼容）；用量场景新增 `memory-embed`、`chapter-edit`、`memory-reconcile`（共 12 项）；新增错误码 `EMBEDDING_MODEL_NOT_CONFIGURED`（409）与 `STORY_LEDGER_ENTRY_NOT_FOUND`（404）。
   - 新增「人物状态与伏笔账本」全套 Zod Schema（`storyLedgerEntryDtoSchema`、CRUD/筛选/AI 校准请求响应）与语义记忆索引/检索契约（`memoryStatusResponseSchema`、`reindexBookMemorySchema`、`semanticMemorySearchSchema`）。
   - 工作流模板扩展至 5 套，新增 `deep_audit`（深度四阶质检流）、新步骤阶段 `editing` / `reconciling` 与五维审校报告契约 `workflowAuditReportSchema`。
   - 整本导出格式扩展为 `['txt', 'md', 'fanqie', 'qidian']`。
2. **AI 管道与编排（`packages/agents`）**：
   - `provider-factory.ts` 新增 `createEmbeddingModel`（支持 `openai-compatible` / `openai` / `google`，不支持协议显式脱敏报错）；`ModelGateway` 新增 `embedText` / `embedMany`（统一超时、预算熔断、Token/费用估算与 `memory-embed` 用量落盘）。
   - `context-assembler.ts` 新增 `story-ledger` 分段注入活跃人物状态与未回收伏笔，并支持基于余弦相似度的前序摘要语义召回（有向量时叠加、无向量时优雅回退）。
   - 新增原创中文深度质检与记忆校准提示词引擎（`deep-audit.ts`），并在 `batch-chapter-workflow.ts` 落地第 5 套模板 `deep_audit` 的完整四阶段闭环。
3. **后端 API 与增量迁移（`apps/server`）**：
   - 生成 Drizzle 增量迁移 `0007_*.sql`：`llm_models` 新增 `model_kind`；`chapter_summaries` 新增 `embedding`（`vector`）与 `embedding_model_ref`；`workflow_steps` 新增 `audit_report_json`；新增第 19 张核心表 `story_ledger_entries`（`(book_id, entry_type, entity_name)` 联合唯一）。
   - `POST /models/:id/test` 支持对 `embedding` 模型实测向量维度；新增语义记忆接口（`GET /books/:bookId/memory/status`、`POST /books/:bookId/memory/reindex`、`POST /books/:bookId/memory/search`）、账本接口（`/books/:bookId/ledger*` 与 `POST /chapters/:chapterId/ledger/reconcile`），并在 `chapter-ai.ts` 自动注入账本与可选语义向量召回。
   - `book-export.ts` 与 `GET /books/:bookId/export` 新增 `fanqie`（番茄排版 TXT）与 `qidian`（起点排版 TXT）渲染器。
4. **后台 Worker（`apps/worker`）**：
   - 扩展 `workflow-repository.ts` 与 `workflow-job.ts`：加载作品 `story_ledger_entries` 与可选默认 Embedding 模型、支持 `deep_audit` 四阶段执行、落盘 `audit_report_json`、原子 upsert 记忆管家校准出的账本条目，并在配置了 Embedding 模型时自动刷新本章摘要向量。
5. **工作台前端（`apps/web`）**：
   - `/models` 支持创建/编辑/标识与一键测通 `embedding` 语义向量模型。
   - 写作工作区右侧栏新增「账本与记忆」面板（人物状态与伏笔 CRUD、按章 AI 校准、一键重建 pgvector 语义索引、语义检索调试），顶部导出菜单新增番茄/起点排版 TXT。
   - `/workflows` 升级支持第 5 套模板 `deep_audit` 创建、筛选、`editing` / `reconciling` 阶段徽标与五维审校雷达/评分卡展示。

## Capabilities

### New Capabilities
- `semantic-memory-and-deep-audit`: 激活 pgvector 语义向量网关与混合语义召回、结构化人物状态与伏笔追踪账本、OpenNovel 风格四阶段深度质检工作流（`deep_audit`）以及番茄/起点平台排版规范导出。

### Modified Capabilities
- 无（全部新增字段与路由均保持对 Change 1–7 既有契约与数据的 100% 向后兼容）。

## Impact

- 跨包触及：`packages/shared`、`packages/agents`、`apps/server`、`apps/worker`、`apps/web` 与 `README.md`。
- 数据库表由 18 张增至 19 张（新增 `story_ledger_entries`），均为增量 DDL，不影响已有数据与迁移幂等性。
- 严格遵守 Clean-room、密钥脱敏、统一 `ModelGateway` 计量与 `maxCostUsd` 预算熔断红线；未配置 Embedding 模型时全部写作与工作流 100% 优雅降级为关键词召回。
