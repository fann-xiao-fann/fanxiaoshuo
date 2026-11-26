# reference-library Specification

## Purpose

提供「梵小说」合规参考书库与 AI 拆书蓝图中心（Reference Library & Deconstruction），支持导入本地 TXT/Markdown/EPUB 样章与番茄/起点等平台风向书单（CSV/JSON），自动识别编码与智能拆章，经统一模型网关拆解出可复用的黄金三章节奏图谱与文风 DNA 蓝图，并支持一键绑定至创作作品以自动驱动章内 AI 写作与批量流水线。

## Requirements

### Requirement: 多格式合规素材导入与智能拆章
The system SHALL support importing reference novels and market booklists through compliant local inputs—including plain text or base64 TXT/Markdown files (with automatic UTF-8/GB18030 decoding and Chinese chapter splitting), standard EPUB archives, batch CSV/JSON market catalog sheets tagged with platform flavor (`fanqie`, `qidian`, `jjwxc`, `zongheng`, `other`), and manual paste—and MUST reject malformed files or empty imports with `400 REFERENCE_IMPORT_INVALID`.

#### Scenario: 导入本地 TXT 或 Markdown 素材并自动识别中文章节
- **WHEN** 用户提交包含 `第一章 ...`、`第二章 ...` 等标题的 TXT/Markdown 文本或 GB18030/UTF-8 编码文件至 `POST /api/v1/library/books/import-text`
- **THEN** 服务端自动解码文本并按章节边界切分为有序 `reference_chapters`，准确统计章节数与总字数，持久化 `reference_books` 并返回 `201` 完整详情

#### Scenario: 导入标准 EPUB 文件提取元信息与正文卷章
- **WHEN** 用户上传标准 `.epub` 文件（base64）至 `POST /api/v1/library/books/import-epub`
- **THEN** 服务端解析 ZIP/OPF spine 与 XHTML 章节正文，提取书名、作者与有序纯文本章节并落库返回 `201`；若压缩包损坏或不含有效文本章节，拒绝请求并返回 `400 REFERENCE_IMPORT_INVALID`

#### Scenario: 批量导入番茄/起点等平台市场书单 CSV 或 JSON
- **WHEN** 用户通过 `POST /api/v1/library/books/import-catalog` 提交包含平台标签、书名、题材、标签、简介与热度备注的 CSV 或 JSON 书单（最多 100 条）
- **THEN** 服务端校验并批量创建对应 `reference_books` 记录（`sourceType: 'catalog_csv'`），返回导入数量与新建列表，且支持在 `/library` 按平台、题材与关键字检索筛选

### Requirement: 参考书库检索、样章按需阅读与独立清理
The system SHALL provide paginated filtering of reference books (`platform`, `genre`, `q`, `hasBlueprint`), lazy on-demand chapter content retrieval (`GET /api/v1/library/books/:refBookId/chapters/:chapterId`), and deletion of reference books without deleting derived blueprints.

#### Scenario: 筛选参考书库并按需查看单章正文
- **WHEN** 用户按 `platform=fanqie` 与关键字查询 `GET /api/v1/library/books`，再打开某本参考书详情并点击具体章节
- **THEN** 列表与详情仅返回章节目录元信息而不携带全书正文，点击单章时经 `GET /api/v1/library/books/:refBookId/chapters/:chapterId` 返回完整正文；跨书或不存在返回 `404 REFERENCE_CHAPTER_NOT_FOUND`

#### Scenario: 删除参考书保留已生成的拆书蓝图
- **WHEN** 用户删除一本已生成过拆书蓝图的参考书（`DELETE /api/v1/library/books/:refBookId`）
- **THEN** 服务端返回 `204` 并级联清理其 `reference_chapters`，已生成的 `reference_blueprints` 保持完好（`referenceBookId` 置为 `null`）且仍可继续被作品绑定复用

### Requirement: 统一网关 AI 拆书引擎与可编辑风格蓝图
The system SHALL analyze selected sample chapters (defaulting to the first 3 chapters) or synopsis metadata of a reference book via `packages/agents` and `ModelGateway` under scene `book-deconstruct`, normalize the analysis into a structured `ReferenceBlueprintData` (`goldenThreeChapters`, `styleDna`, `conflictPattern`, `characterArchetypes`, `promptDirective`) enforcing originality guardrails, and allow users to browse, edit, and delete blueprints.

#### Scenario: 对参考书发起一键 AI 拆书并落盘计量
- **WHEN** 用户对某本参考书提交 `POST /api/v1/library/books/:refBookId/deconstruct`（可选指定章节索引列表与角色覆盖，默认取前 3 章与 `showrunner` 角色）
- **THEN** 服务端前置校验目标写书角色已绑定可用模型（未绑定返回 `409 AGENT_ROLE_UNBOUND`），经 `ModelGateway` 执行拆书并落盘 `llm_usage_logs`（`scene = 'book-deconstruct'`），将结构化蓝图持久化至 `reference_blueprints`、更新 `hasBlueprint = true` 并返回 `201` 蓝图详情

#### Scenario: 人工精调保存拆书蓝图的风格指令
- **WHEN** 用户在蓝图详情页修改 `title`、`summary` 或 `promptDirective` 并提交 `PATCH /api/v1/library/blueprints/:blueprintId`
- **THEN** 服务端更新持久化蓝图并返回 `200` 最新 DTO，后续所有绑定该蓝图的写作调用均即时生效

### Requirement: 作品绑定拆书蓝图并自动注入章内 AI 写作与批量流水线
The system SHALL allow each active creation book to bind or unbind a `ReferenceBlueprint` (`GET/PUT /api/v1/books/:bookId/reference-blueprint`), and MUST automatically inject the bound blueprint's rhythm, style DNA, forbidden cliches, and originality directive into both Chapter AI Writer context assembly (preview and stream) and background Worker batch workflows.

#### Scenario: 作品绑定蓝图后在章内 AI 上下文预览与流式生成中自动生效
- **WHEN** 用户通过 `PUT /api/v1/books/:bookId/reference-blueprint` 为作品绑定某份拆书蓝图，随后调用 `POST /api/v1/chapters/:chapterId/ai/context-preview` 或 `/ai/stream`
- **THEN** 组装后的上下文自动包含 `reference-blueprint` 分段（含平台风味、文风 DNA、冲突循环、禁用套话与原创防抄袭指令），计入预算预览并进入最终模型提示词

#### Scenario: 批量写书流水线 Worker 自动感知作品绑定的拆书蓝图
- **WHEN** 绑定了拆书蓝图的作品启动一个批量写书流水线（`outline_only` / `write_chapters` / `full_pipeline`）
- **THEN** Worker 加载章节上下文时一并读取 `book_reference_bindings` 关联的蓝图并传入 Mastra 单章工作流，使 `showrunner` 拆细纲与 `writer` 逐章成文遵循同一节奏与文风约束

#### Scenario: 解绑或删除蓝图后自动恢复默认写作上下文
- **WHEN** 用户提交 `{ blueprintId: null }` 解绑蓝图，或直接删除该蓝图（`DELETE /api/v1/library/blueprints/:blueprintId`）
- **THEN** 该书的绑定关系清除，后续上下文组装不再注入已删除/解绑的蓝图且不产生 404 或空指针异常

### Requirement: 参考书库与拆书蓝图工作台界面
The system SHALL provide a live `/library` workbench interface featuring Reference Books and Blueprints views, file/catalog import dialogs, chapter reader preview, one-click AI deconstruction, blueprint editor, one-click bind-to-book action, and an active blueprint status bar inside the book writing workspace.

#### Scenario: 在参考书库导入拆书并一键绑定到作品工作区
- **WHEN** 用户在 `/library` 导入素材、触发「AI 拆书」生成蓝图并点击「应用到作品」选择目标书籍，随后打开 `/books/:bookId` 的「设定集」面板
- **THEN** 设定集面板立即展示当前已挂载的拆书蓝图名称与平台风味徽标，并支持一键切换、解绑或跳回 `/library`
