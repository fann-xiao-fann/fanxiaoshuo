# Technical Design: `semantic-memory-and-deep-audit`

## 1. 架构决策（Architecture & Key Decisions）

1. **保持 4 个核心写书角色不变，用 `modelKind` 解耦 Embedding 能力**：
   - `AGENT_ROLES` 保持 `['showrunner', 'lorekeeper', 'writer', 'critic']` 4 个写书角色，避免破坏 Change 1–7 所有角色路由规格与既有测试。
   - 在 `llm_models` 增量添加 `model_kind`（`'chat' | 'embedding'`，默认 `'chat'`）。系统解析默认 Embedding 模型规则为：选取已启用 Provider 下已启用的 `model_kind = 'embedding'` 模型（若接口传入 `modelId` 则优先校验并使用指定模型，否则按 `updated_at DESC` 取最新启用的 Embedding 模型）。
   - `POST /api/v1/models/:id/test` 按 `model.modelKind` 分发：`'chat'` 走既有 `testConnectivity`，`'embedding'` 走 `gateway.embedText` 并在 `replyPreview` 中回传向量维度（如 `向量连通正常（维度 16）`），用量场景记为 `memory-embed`。
2. **pgvector 向量列与优雅降级（Graceful Degradation）**：
   - 复用 `schema.ts` 已有的不定维 `pgVector` 自定义类型（支持任意维度 384 / 768 / 1024 / 1536 / 3072，切换模型不需 DDL 重建）。
   - 为 `chapter_summaries` 补充 `embedding`（`vector`）与 `embedding_model_ref`（`text`），与 `knowledge_cards` 对齐。
   - 混合召回策略：未配置启用态 Embedding 模型、或书籍尚无任何向量、或上游 Embedding 接口抖动时，章内写作与批量流水线一律静默降级为 Change 3 关键词召回（零报错、零阻断）。
3. **人物状态与伏笔账本（`story_ledger_entries`）幂等模型**：
   - 表内以 `(book_id, entry_type, entity_name)` 建唯一索引 `story_ledger_book_type_entity_unique`：无论人工保存还是 MemoryManager AI 校准，同一人物或同一伏笔线索都执行幂等 Upsert，持续更新最新状态、摘要、证据与最近出场章节，绝不随百章连载产生重复脏行。
   - 上下文注入位于 `context-assembler.ts` 的 `story-ledger` 分段（紧随 `knowledge-cards` 之后），只注入 `status` 为 `active` / `planted` / `progressed` 的未完结/活跃条目，并参与 `shrinkOnce` 确定性 Token 预算裁剪。
4. **OpenNovel 风格四阶段深度质检流（`deep_audit`）**：
   - 复用现有 `fanxiaoshuo-batch-chapter` Mastra 3-Step 骨架（`plan-outline` → `draft-and-review` → `extract-summary`），在 `draft-and-review` 内部按 `template === 'deep_audit'` 增加 `editing` 精修环节与 5 维审校解析器（`parseDeepAuditReview`），在 `extract-summary` 内部增加 `reconciling` 账本校准环节（调用 `lorekeeper`、`scene = 'memory-reconcile'`），结果通过 `BatchChapterWorkflowOutput` 的 `auditReport` 与 `ledgerUpdates` 返回给 Worker 统一事务落盘。
   - 全部 4 个阶段（`writing` → `editing` → `reviewing`/`reworking` → `summarizing`/`reconciling`）在每次 `ModelGateway` 调用前均检查 `shouldStop` 与实时 `BudgetContext`，严格保证成本可控与断点安全。
   - `POST /workflows/runs` 在创建 `deep_audit` 批次时默认开启 `enableCritic: true` 与 `enableSummary: true`（除非调用方显式传 `false`），并前置校验所需角色模型绑定。
5. **番茄 / 起点排版导出纯函数设计**：
   - 扩展 `packages/shared/src/constants/books.ts` 的 `EXPORT_FORMATS = ['txt', 'md', 'fanqie', 'qidian']` 与 `EXPORT_FORMAT_META`（附带 `fileSuffix` 方便拼接 `-番茄排版` / `-起点排版`）。
   - `apps/server/src/export/book-export.ts` 保持 `txt` / `md` 渲染结果 100% 不变，为 `fanqie` / `qidian` 实现独立纯函数排版器（智能去重章标前缀、全角段首缩进 `　　`、平台分段空行策略与分卷分隔线）。

## 2. 数据库增量迁移（`apps/server/drizzle/0007_*.sql`）

1. `ALTER TABLE llm_models ADD COLUMN model_kind text NOT NULL DEFAULT 'chat';`
2. `ALTER TABLE chapter_summaries ADD COLUMN embedding vector;`
3. `ALTER TABLE chapter_summaries ADD COLUMN embedding_model_ref text;`
4. `ALTER TABLE workflow_steps ADD COLUMN audit_report_json jsonb;`
5. `CREATE TABLE story_ledger_entries (...)`（第 19 张核心表）：
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE`
   - `entry_type varchar(32) NOT NULL`（`character_state` | `foreshadowing` | `world_event`）
   - `entity_name varchar(120) NOT NULL`
   - `status varchar(32) NOT NULL DEFAULT 'active'`（`active` | `planted` | `progressed` | `resolved` | `abandoned`）
   - `summary text NOT NULL DEFAULT ''`
   - `evidence text NOT NULL DEFAULT ''`
   - `last_chapter_id uuid REFERENCES chapters(id) ON DELETE SET NULL`
   - `last_chapter_title varchar(120) NOT NULL DEFAULT ''`
   - `source varchar(16) NOT NULL DEFAULT 'manual'`（`manual` | `ai`）
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
   - 唯一索引：`story_ledger_book_type_entity_unique (book_id, entry_type, entity_name)`
   - 查询索引：`story_ledger_book_type_status_idx (book_id, entry_type, status)`

## 3. 新增 / 扩展 REST 接口清单（前缀 `/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST/PATCH/GET | `/models` | 新增可选 `modelKind`（`'chat' \| 'embedding'`，默认 `'chat'`） |
| POST | `/models/:id/test` | 支持 `embedding` 模型实测向量并记录 `memory-embed` 用量 |
| GET | `/books/:bookId/memory/status` | 查询本书向量索引覆盖率（设定卡/摘要已向量化数、账本条目数、当前默认 Embedding 模型） |
| POST | `/books/:bookId/memory/reindex` | 批量向量化全书设定卡与章节摘要（无可用 Embedding 模型返回 `409 EMBEDDING_MODEL_NOT_CONFIGURED`） |
| POST | `/books/:bookId/memory/search` | 混合语义检索（向量余弦 + 关键词），返回设定卡、章节摘要与账本匹配结果 |
| GET/POST | `/books/:bookId/ledger` | 查询/筛选（`entryType`/`status`/`q`）与创建/幂等更新账本条目 |
| PATCH/DELETE | `/books/:bookId/ledger/:entryId` | 编辑与删除单条账本条目 |
| POST | `/chapters/:chapterId/ledger/reconcile` | 经 `lorekeeper` 从本章正文校准人物状态与伏笔账本并落盘 `memory-reconcile` 用量 |
| GET | `/workflows/templates` | 返回 5 套内置模板（新增 `deep_audit`） |
| GET | `/books/:bookId/export` | 扩展支持 `?format=fanqie\|qidian`（兼容既有 `txt\|md`） |

## 4. 跨包并行波次（Git Worktree Ownership）

- **Wave 1** (`packages/shared`)：冻结全部常量、错误码、Zod Schema、类型与单元测试 → 合入 `main`。
- **Wave 2A** (`packages/agents`) ∥ **Wave 2B** (`apps/web`)：互不重叠目录并行开发与测试 → 合入 `main`。
- **Wave 3A** (`apps/server`) ∥ **Wave 3B** (`apps/worker`)：互不重叠目录并行开发（Server Drizzle `0007_*.sql` 与 Worker 原生 `pg` SQL 严格按本设计表列名对齐）→ 合入 `main`。
- **Wave 4**（全仓集成验收）：跨包缝隙审计、全仓 `typecheck`/`test`/`build`、真实 Docker PostgreSQL 幂等迁移 x2、真实 8+ 项分布式端到端冒烟（含 Mock OpenAI `/v1/embeddings` + `/v1/chat/completions` + 真实 PG pgvector 读写 + `deep_audit` 四阶闭环 + 账本自动校准 + 番茄/起点导出）与文档更新。
