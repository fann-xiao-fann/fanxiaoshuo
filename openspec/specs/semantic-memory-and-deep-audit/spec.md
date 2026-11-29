# semantic-memory-and-deep-audit Specification

## Purpose

激活「梵小说」的 pgvector 语义记忆检索层与动态人物状态/伏笔追踪账本，新增 OpenNovel 风格的四阶段深度质检工作流模板（`deep_audit`：执笔成文 → 编辑精修 → 五维审校返工 → 记忆管家校准），并扩展番茄/起点平台排版规范整本导出，全面提升长篇连载的一致性、文笔质量与交付效率。

## Requirements

### Requirement: 语义向量模型注册、统一网关计量与 pgvector 混合语义召回
The system SHALL support `modelKind: 'chat' | 'embedding'` (default `'chat'`) in the model registry, route all embedding calls through `ModelGateway` (`memory-embed`) with persistent usage logging, expose book vector indexing/status/search APIs (`/memory/status`, `/memory/reindex`, `/memory/search`), and fall back gracefully to keyword recall when unavailable.

#### Scenario: 注册语义向量模型并一键测通与全书重建向量索引
- **WHEN** 用户在模型目录创建 `modelKind: 'embedding'` 的模型，调用 `POST /api/v1/models/:id/test` 测通，并对包含设定卡与章节摘要的书籍调用 `POST /api/v1/books/:bookId/memory/reindex`
- **THEN** 测通返回 `success: true` 并记录向量维度与 `memory-embed` 用量日志；全书重建索引批量生成向量落盘至 `knowledge_cards.embedding` 与 `chapter_summaries.embedding`，随后 `GET /api/v1/books/:bookId/memory/status` 返回准确的已索引数量与模型标识

#### Scenario: 基于 pgvector 语义相似度检索远期伏笔与设定卡
- **WHEN** 设定卡与查询文本无字面关键词重叠但语义向量高度相似，调用 `POST /api/v1/books/:bookId/memory/search` 或章内 `POST /api/v1/chapters/:chapterId/ai/context-preview`
- **THEN** 系统通过 `ModelGateway.embedText` 计算查询向量并叠加余弦相似度得分，成功召回该设定卡；若系统未配置任何启用中的 `embedding` 模型，`reindex` 返回 `409 EMBEDDING_MODEL_NOT_CONFIGURED`，而章内写作与上下文预览自动降级为关键词召回不报错

### Requirement: 人物状态与伏笔追踪账本（Story Ledger）与自动上下文注入
The system SHALL persist per-book `story_ledger_entries` (`character_state` / `foreshadowing` / `world_event`) with idempotent upsert by `(bookId, entryType, entityName)`, provide CRUD and AI reconciliation (`POST /api/v1/chapters/:chapterId/ledger/reconcile`), and inject active entries into chapter writing and workflows as a budget-aware `story-ledger` section.

#### Scenario: 手动维护账本并通过章节正文 AI 校准自动推进伏笔状态
- **WHEN** 作者为作品新增一条 `foreshadowing` 条目（状态 `planted`），随后对新写完的章节调用 `POST /api/v1/chapters/:chapterId/ledger/reconcile`
- **THEN** 服务端经 `lorekeeper` 角色和统一网关解析正文中的人物状态变化与伏笔推进，按 `(bookId, entryType, entityName)` 幂等更新已有伏笔为 `progressed`/`resolved` 并新增新人物状态，同时落盘 `memory-reconcile` 用量日志

#### Scenario: 账本条目自动注入章内 AI 写作与上下文预览
- **WHEN** 作品存在活跃人物状态与未回收伏笔，用户请求 `POST /api/v1/chapters/:chapterId/ai/context-preview`
- **THEN** 返回的分段列表中包含 `key: 'story-ledger'` 分段与相应状态/伏笔摘要，且受 `maxContextTokens` 预算裁剪管线统一约束

### Requirement: 四阶段深度质检工作流模板（`deep_audit`）
The system SHALL expose `deep_audit` as the 5th built-in workflow template, running `writing` → `editing` (`chapter-edit`) → 5-dimension `reviewing`/`reworking` → `summarizing`/`reconciling` (`memory-reconcile`), persisting `workflow_steps.audit_report_json` and story ledger updates while honoring `maxCostUsd` budget circuit-breakers and stop checkpoints.

#### Scenario: 完整跑通深度四阶质检流并落盘五维报告与账本更新
- **WHEN** Worker 消费一个 `template: 'deep_audit'` 的批量任务（`mode: 'full_pipeline'`）
- **THEN** 每章依次流转 `planning` → `writing` → `editing` → `reviewing`（未及格触发针对弱项维度的 `reworking`）→ `summarizing` → `reconciling` → `done`，推送对应 SSE 阶段事件，`workflow_steps.audit_report_json` 完整保存 5 个维度分数（`consistency`、`pacing`、`characterVoice`、`hookStrength`、`proseQuality`）与 `ledgerUpdatesCount`，且 `story_ledger_entries` 自动新增或更新对应人物状态与伏笔条目

#### Scenario: 深度四阶质检流途中触及预算上限时安全熔断
- **WHEN** `deep_audit` 批次在 `editing` 或 `reviewing` 阶段前累计费用达到 `maxCostUsd`
- **THEN** Worker 立即中止后续阶段调用，将已消耗费用累加到批次账本并收敛为 `paused`（`BUDGET_EXCEEDED`），不重复重试扣费

### Requirement: 番茄与起点平台排版规范整本导出
The system SHALL extend `GET /api/v1/books/:bookId/export` to support `format=fanqie` and `format=qidian` in addition to `txt` and `md`, formatting chapter headers, volume dividers, full-width Chinese indentation (`　　`), paragraph spacing, and RFC 5987 filenames while keeping `txt` and `md` output 100% backward compatible.

#### Scenario: 按番茄与起点规范导出整本 TXT 文件
- **WHEN** 客户端请求 `GET /api/v1/books/:bookId/export?format=fanqie` 与 `?format=qidian`
- **THEN** 服务端分别返回符合番茄（全角首行缩进 + 段落空行 + 规范章标，文件名含 `-番茄排版.txt`）与起点（分卷分隔标题 + 规范章标 + 全角首行缩进紧凑段落，文件名含 `-起点排版.txt`）排版的 UTF-8 文本，且自动剔除回收站中的卷章

### Requirement: 工作台语义记忆、账本与深度质检可视化交互
The system SHALL upgrade `/models` to manage and test `embedding` models, add a Story Ledger & Semantic Memory panel and 4-format export menu in the Book Workspace, and upgrade `/workflows` to select/filter `deep_audit`, show `editing`/`reconciling` badges, and render per-step 5-dimension audit scorecards.

#### Scenario: 在写作工作区与流水线控制台完成账本、语义索引与五维质检查看
- **WHEN** 用户在写作工作区打开「账本与记忆」面板执行 AI 校准或语义索引重建、使用导出下拉菜单选择番茄/起点排版，或在 `/workflows` 查看已完成的 `deep_audit` 批次
- **THEN** 界面分别展示最新的人物状态/伏笔徽标与索引覆盖率、触发对应平台排版下载，以及逐章 5 维得分卡与账本更新计数
