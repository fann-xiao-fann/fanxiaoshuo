# Design: reference-library-and-deconstruct

## 1. 架构决策与合规边界

1. **合规替代盗版全量爬虫**：
   - 本变更绝不内置任何绕过番茄/起点反爬、字体混淆加密、登录墙或验证码的外部网络爬虫；
   - 提供 4 种 100% 合规的本地输入通道：**TXT/Markdown 文本与文件上传（支持 UTF-8 & GB18030 自动解码与中文章节切分）**、**标准 EPUB 文件解析（零额外 npm 依赖，使用 Node 22 内置 `zlib`）**、**市场书单 CSV/JSON 批量导入**、**手工新建/粘贴样章**。
2. **与一期 `books` 解耦的 1:1 绑定表**：
   - 采用独立表 `book_reference_bindings`（仿照 Change 3 的 `book_outlines` 模式），不修改 `books` 表结构与 Change 2 既有 DTO/测试；
   - `book_reference_bindings` 外键均设 `ON DELETE CASCADE`（删书或删蓝图自动清理绑定，绝不遗留悬空外键）；
   - `reference_blueprints.reference_book_id` 设 `ON DELETE SET NULL`，确保清理参考书原文后拆出的风格蓝图仍可独立留存复用。
3. **跨包统一注入**：
   - `packages/agents` 的 `assembleChapterContext` 新增预算感知分段 `reference-blueprint`（位于 `book-outline` 之后、`knowledge-cards` 之前，确保风格规律优先保留并在极端紧预算下可确定性裁剪）；
   - Server 的 `routes/chapter-ai.ts` 与 Worker 的 `workflow-repository.ts` 均从 `book_reference_bindings JOIN reference_blueprints` 读取绑定蓝图并透传，确保章内 AI 写作与批量流水线共享同一风格与节奏 DNA。

---

## 2. 共享契约冻结（`packages/shared`）

### 2.1 常量与错误码扩展

1. `packages/shared/src/constants/runtime.ts`：
   - `USAGE_SCENES` 追加 `bookDeconstruct: 'book-deconstruct'`。
   - `USAGE_SCENE_LABELS` 追加 `'book-deconstruct': 'AI 拆书'`（覆盖全部 8 场景）。
2. `packages/shared/src/errors.ts`：
   - `REFERENCE_BOOK_NOT_FOUND`（404）
   - `REFERENCE_CHAPTER_NOT_FOUND`（404）
   - `REFERENCE_BLUEPRINT_NOT_FOUND`（404）
   - `REFERENCE_IMPORT_INVALID`（400）

### 2.2 领域枚举（`packages/shared/src/constants/library.ts`）

- `REFERENCE_PLATFORMS = ['fanqie', 'qidian', 'jjwxc', 'zongheng', 'other'] as const`
  - 中文标签 `REFERENCE_PLATFORM_LABELS`: `fanqie: '番茄风味'`, `qidian: '起点风味'`, `jjwxc: '晋江风味'`, `zongheng: '纵横风味'`, `other: '通用/其他'`
- `REFERENCE_SOURCE_TYPES = ['text_import', 'epub_import', 'catalog_csv', 'manual_paste'] as const`
  - 中文标签 `REFERENCE_SOURCE_TYPE_LABELS`
- `REFERENCE_IMPORT_ENCODINGS = ['auto', 'utf-8', 'gb18030'] as const`
- 安全上限常量：
  - `MAX_REFERENCE_CHAPTERS_PER_IMPORT = 200`
  - `MAX_REFERENCE_CATALOG_BATCH = 100`
  - `MAX_REFERENCE_DECONSTRUCT_CHAPTERS = 5`
  - `DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS = 3`
  - `MAX_REFERENCE_TEXT_BYTES = 4 * 1024 * 1024`（4 MB，配合路由 `bodyLimit: 6 * 1024 * 1024` 支持 base64 编码后 4MB 文件上传）

### 2.3 Zod Schema 与 DTO（`packages/shared/src/schemas/library.ts`）

- `referenceBookMetricsSchema`（`strictObject`）：`wordCountHint?: number | null`, `rating?: number | null`, `heatScore?: string`, `statusLabel?: string`, `notes?: string`
- `referenceChapterSummarySchema`（`strictObject`）：`id`, `referenceBookId`, `chapterIndex`, `title`, `wordCount`, `createdAt`
- `referenceChapterDetailSchema`（继承 summary + `contentText`）
- `referenceBookSummarySchema`（`strictObject`）：`id`, `title`, `author`, `platform`, `genre`, `tags`, `synopsis`, `sourceType`, `metrics`, `chapterCount`, `totalWordCount`, `hasBlueprint`, `createdAt`, `updatedAt`
- `referenceBlueprintDataSchema`（`strictObject`）：
  - `goldenThreeChapters`: `{ openingHook: string, chapter1Goal: string, chapter2Goal: string, chapter3Goal: string, pacingCurve: string }`
  - `styleDna`: `{ pov: string, sentenceRhythm: string, dialogueRatio: string, emotionalTone: string, signatureTechniques: string[], forbiddenCliches: string[] }`
  - `conflictPattern`: `{ coreLoop: string, hookDensity: string, payoffStyle: string, cliffhangerFormula: string }`
  - `characterArchetypes`: `Array<{ roleType: string, traits: string, dynamicWithProtagonist: string }>`（0–8 项）
  - `promptDirective`: `string`（核心浓缩风格指令，max 3000 字）
- `referenceBlueprintDtoSchema`（`strictObject`）：`id`, `referenceBookId: uuid | null`, `title`, `platformFlavor`, `genre`, `summary`, `blueprint: ReferenceBlueprintData`, `analyzedChapters`, `modelRef`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `createdAt`, `updatedAt`
- `referenceBookDetailSchema`（继承 `referenceBookSummarySchema` + `chapters: ReferenceChapterSummary[]` + `blueprints: ReferenceBlueprintDto[]`）
- 请求/查询/响应 Schema（全部 `strictObject`）：
  - `createReferenceBookSchema`（含可选 `chapters?: Array<{ title, contentText }>`）
  - `importReferenceTextSchema`（`title`, `author?`, `platform?`, `genre?`, `tags?`, `synopsis?`, `rawText?`, `contentBase64?`, `encoding?`: `'auto' | 'utf-8' | 'gb18030'`，refine 要求 `rawText` 与 `contentBase64` 二选一）
  - `importReferenceEpubSchema`（`title?`, `author?`, `platform?`, `genre?`, `tags?`, `synopsis?`, `fileBase64`）
  - `importReferenceCatalogItemSchema`、`importReferenceCatalogSchema`（`format: 'json' | 'csv'`, `items?`, `csvText?`, `defaultPlatform?`，refine 校验对应载荷非空）
  - `importReferenceCatalogResponseSchema`（`importedCount`, `items: ReferenceBookSummary[]`）
  - `referenceBookListQuerySchema` / `referenceBookListResponseSchema`
  - `deconstructReferenceBookSchema`（`title?`, `role?`, `chapterIndices?: number[]` 最多 5 项, `focusNote?: string` max 1000）
  - `updateReferenceBlueprintSchema`（可选修改 `title`、`platformFlavor`、`genre`、`summary`、`blueprint`）
  - `referenceBlueprintListQuerySchema` / `referenceBlueprintListResponseSchema`
  - `bookReferenceBindingResponseSchema`（`{ bookId: uuid, blueprint: ReferenceBlueprintDto | null }`）
  - `updateBookReferenceBindingSchema`（`{ blueprintId: uuid | null }`）

### 2.4 纯函数解析工具（`packages/shared/src/utils/reference-import.ts`）

- `splitReferenceTextChapters(rawText: string, options?: { maxChapters?: number; fallbackTitle?: string })`：
  - 统一归一化 CRLF → LF；
  - 识别常见中文网文章节标题（`^\s*(第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷集部][^\n]{0,60}|Chapter\s+\d+[^\n]{0,60}|#{1,3}\s+[^\n]{1,60})\s*$`）；
  - 保留序章/楔子（若第一章前有超过 50 字内容自动归为「序章 / 引言」）；
  - 若全文未匹配任何章节标题，若全文非空则整篇作为 1 章（或超 15,000 字按段落自动切分），过滤空白章节并截断至 `MAX_REFERENCE_CHAPTERS_PER_IMPORT`。
- `parseReferenceCatalogCsv(csvText: string, defaultPlatform?: ReferencePlatform)`：
  - RFC 4180 兼容 CSV 解析器（支持双引号字段内含逗号/换行/转义引号、中英文表头别名映射：`书名/title`、`作者/author`、`平台/platform`、`题材/分类/genre`、`标签/tags`、`简介/synopsis`、`字数/wordCountHint`、`评分/rating`、`热度/heatScore`、`状态/statusLabel`、`备注/notes`）；
  - 平台中文别名自动归一（如「番茄/番茄小说」→ `fanqie`、「起点/起点中文网」→ `qidian`、「晋江」→ `jjwxc`、「纵横」→ `zongheng`）。

---

## 3. 数据库表结构（`apps/server` · `0005_*.sql`，全库 18 表）

1. **`reference_books`**：`id` uuid PK、`title` varchar(200)、`author` varchar(120)、`platform` varchar(32) default `'other'`、`genre` varchar(80)、`tags_json` jsonb default `'[]'`、`synopsis` text default `''`、`source_type` varchar(32)、`metrics_json` jsonb default `'{}'`、`chapter_count` integer default 0、`total_word_count` integer default 0、`has_blueprint` boolean default false、`created_at`、`updated_at`。索引：`reference_books_platform_idx (platform)`、`reference_books_updated_idx (updated_at)`。
2. **`reference_chapters`**：`id` uuid PK、`reference_book_id` uuid FK `reference_books.id` ON DELETE CASCADE、`chapter_index` integer、`title` varchar(200)、`content_text` text default `''`、`word_count` integer default 0、`created_at`。唯一索引：`reference_chapters_book_index_unique (reference_book_id, chapter_index)`。
3. **`reference_blueprints`**：`id` uuid PK、`reference_book_id` uuid nullable FK `reference_books.id` ON DELETE SET NULL、`title` varchar(200)、`platform_flavor` varchar(32) default `'other'`、`genre` varchar(80)、`summary` text default `''`、`blueprint_json` jsonb notNull、`analyzed_chapters` integer default 0、`model_ref` varchar(256) nullable、`input_tokens` integer default 0、`output_tokens` integer default 0、`estimated_cost_usd` numeric(12,6) default `'0'`、`created_at`、`updated_at`。索引：`reference_blueprints_book_idx (reference_book_id)`、`reference_blueprints_platform_idx (platform_flavor)`。
4. **`book_reference_bindings`**：`book_id` uuid PK FK `books.id` ON DELETE CASCADE、`blueprint_id` uuid notNull FK `reference_blueprints.id` ON DELETE CASCADE、`created_at`、`updated_at`。索引：`book_reference_bindings_blueprint_idx (blueprint_id)`。

---

## 4. `packages/agents` 拆书引擎与上下文蓝图注入

1. **`packages/agents/src/prompts/deconstruct.ts`**：
   - `buildDeconstructPrompts(input)`：输入参考书元信息 + 选定样章（默认前 3 章，总样本字数上限 12,000 字按章均匀截断），明确要求输出结构化 JSON（对应 `referenceBlueprintDataSchema`），硬性约束**禁止照搬原著专有名词、人物姓名或原文桥段**。
   - `parseDeconstructOutput(rawText, fallback)`：剥离 Markdown JSON 代码块 + 宽容字段归一化 + 确定性文本兜底，返回 `{ summary, blueprint: ReferenceBlueprintData }`，保证 100% 通过 `referenceBlueprintDataSchema.parse(...)`。
2. **`packages/agents/src/library/deconstruct-reference-book.ts`**：
   - `deconstructReferenceBook(gateway, input)`：调用 `gateway.generateText({ config, role, scene: USAGE_SCENES.bookDeconstruct, ... })`，解析并返回 `{ summary, blueprint, analyzedChapters, modelRef, inputTokens, outputTokens, estimatedCostUsd, latencyMs }`。
3. **上下文注入扩展（向后兼容，全可选字段）**：
   - `ContextReferenceBlueprintInput`：`{ title, platformFlavor, genre?, summary?, blueprint: ReferenceBlueprintData }`。
   - `assembleChapterContext`（`packages/agents/src/context/context-assembler.ts`）：接受可选 `referenceBlueprint?: ContextReferenceBlueprintInput | null`，在 `book-outline` 与 `knowledge-cards` 之间插入 `reference-blueprint` 分段（label: `'参考拆书蓝图'`），清晰呈现风格 DNA、冲突循环、禁用套话、核心指导与「严禁照搬原著剧情与原句」原创护栏，并纳入预算统计与裁剪。
   - `buildChapterOutlinePrompts` 与 `BatchChapterWorkflowInput` 同步接受可选 `referenceBlueprint`，并透传给 `plan-outline` 与 `draft-and-review` 阶段。

---

## 5. 服务端与 Worker 集成

- **Server (`apps/server`)**：
  - `apps/server/src/services/epub-parser.ts`：零外部依赖标准 ZIP（Store + Deflate `zlib.inflateRawSync`）解析器，定位 `META-INF/container.xml` → OPF `metadata`（title/creator）与 `spine` → 依序提取 XHTML 正文并剥离 HTML 标签/实体；非法压缩包或零有效章节抛出 `ApiError(REFERENCE_IMPORT_INVALID)`。
  - `apps/server/src/services/text-decoder.ts`：支持 `utf-8`（自动剥 BOM）、`gb18030` 与 `auto`（先严格 UTF-8 `fatal: true` 尝试，失败自动回退 `gb18030`）。
  - `apps/server/src/routes/library.ts`：注册全部 15 个 REST 端点（导入路由设置 `bodyLimit: 6 * 1024 * 1024`）。
  - `apps/server/src/routes/chapter-ai.ts`：在 `context-preview` 与 `/ai/stream` 中读取 `deps.bookReferenceBindings.findBlueprintByBookId(bookId)` 并透传给 `assembleChapterContext`！
- **Worker (`apps/worker`)**：
  - `apps/worker/src/db/workflow-repository.ts`：`loadChapterContextData(bookId, chapterId)` 新增原生 SQL 查询 `SELECT b.title, b.platform_flavor, b.genre, b.summary, b.blueprint_json FROM book_reference_bindings r INNER JOIN reference_blueprints b ON b.id = r.blueprint_id WHERE r.book_id = $1::uuid`，解析为 `referenceBlueprint` 返回。
  - `apps/worker/src/jobs/workflow-job.ts`：`buildWorkflowInput` 将 `chapterContext.referenceBlueprint` 传入 `runtime.runBatchChapterWorkflow`。

---

## 6. 前端界面与交互（`apps/web`）

- **导航与路由**：`routes.ts` 与 `WorkbenchLayout.vue` 在 `/books` 后新增 `/library`（「参考书库」，`LibraryOutline` 图标）。
- **`/library` 主页（`LibraryView.vue` + `apps/web/src/components/library/`）**：
  - 顶栏筛选（平台风味、关键字、是否已拆书）+ 导入操作组（「导入 TXT / MD」、「导入 EPUB」、「导入书单 CSV/JSON」、「手动录入」）。
  - 双标签页：**「参考书库」**（左侧参考书列表、右侧详情含元信息/标签/章节列表、点击章节抽屉阅读原文、一键「AI 拆书」弹窗选章与角色）与 **「拆书蓝图库」**（蓝图卡片网格、可视化详情抽屉含黄金三章/文风 DNA/冲突公式/人物原型/在线编辑 `promptDirective`、一键「应用到作品」弹窗绑定至任意活跃书籍）。
- **写作工作区联动（`BookBiblePanel.vue`）**：
  - 顶部增加「参考风格蓝图」轻量状态条：展示已绑定蓝图名称与平台风味徽标，提供下拉快速切换/解绑以及「去参考书库」直达链接。
