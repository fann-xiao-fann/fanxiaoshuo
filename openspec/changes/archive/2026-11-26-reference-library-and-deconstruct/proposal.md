# Proposal: reference-library-and-deconstruct

## Why

「梵小说」一期已完成书架编辑、Book Bible、章内 AI 写作、多 Agent 批量流水线与创作工具盒的完整闭环。进入二期后，网文作者在立项、拆细纲与连载写作中有一个高频痛点：需要把个人整理的番茄/起点等平台风向书单、公版或自有样章素材集中纳入工作台管理，并一键拆解成可复用的「黄金三章节奏图谱」与「文风 DNA 蓝图」，在写新书与跑批量流水线时直接挂载套用。

同时，必须严守版权合规与 Clean-room 红线：**绝不编写绕过平台反爬、字体混淆加密、验证码或付费墙的全量盗版爬虫**，而是提供多格式本地合规导入（TXT / Markdown / EPUB / 书单 CSV·JSON / 样章粘贴）+ AI 结构化拆书引擎 + 蓝图绑定注入能力，让写作引擎只吸收节奏与文风规律，产出 100% 原创内容，并为后续 Change 7（拆书仿写工作流）打下核心数据底座。

## What Changes

1. **共享契约扩展（`packages/shared`）**：
   - 扩展 `USAGE_SCENES`（新增 `bookDeconstruct: 'book-deconstruct'` 及中文标签 `'AI 拆书'`）与 `API_ERROR_CODES`（新增 `REFERENCE_BOOK_NOT_FOUND`、`REFERENCE_CHAPTER_NOT_FOUND`、`REFERENCE_BLUEPRINT_NOT_FOUND`、`REFERENCE_IMPORT_INVALID`）。
   - 新增 `packages/shared/src/constants/library.ts`、`packages/shared/src/schemas/library.ts` 与纯函数解析工具 `packages/shared/src/utils/reference-import.ts`：定义参考书平台枚举（`fanqie` / `qidian` / `jjwxc` / `zongheng` / `other`）、来源类型、市场指标、章节 DTO、AI 拆书蓝图结构 `ReferenceBlueprintData`（黄金三章图谱、文风 DNA、冲突循环、抽象人物原型、浓缩风格指令 `promptDirective`）、书籍蓝图绑定 DTO，以及中文章节智能切分器与 CSV 书单解析器。
2. **AI 拆书引擎与蓝图上下文注入（`packages/agents`）**：
   - 新增 `packages/agents/src/prompts/deconstruct.ts` 与 `packages/agents/src/library/deconstruct-reference-book.ts`：原创中文拆书 Prompt（明确禁止照搬原著人名与桥段）、`ModelGateway` 统一执行（`scene = 'book-deconstruct'`）与确定性 JSON 抽取/兜底解析器。
   - 扩展 `packages/agents/src/context/context-assembler.ts`、`packages/agents/src/prompts/batch-workflow.ts` 与 `packages/agents/src/workflows/batch-chapter-workflow.ts`：支持可选 `referenceBlueprint` 上下文分段（按预算参与裁剪），使章内 AI 写作与批量流水线均可直接感知当前书籍挂载的风格与节奏蓝图。
3. **服务端持久化、零依赖 EPUB 解析与 15 个 REST 接口（`apps/server`）**：
   - 新增 4 张核心表（`reference_books`、`reference_chapters`、`reference_blueprints`、`book_reference_bindings`，生成 `0005_*.sql` 迁移，全库共 18 张表）。
   - 新增零外部依赖的 Node `zlib` EPUB 解析器（`apps/server/src/services/epub-parser.ts`，支持标准 ZIP/OPF/XHTML 提取）与 GB18030/UTF-8 编码自动识别。
   - 新增 `/api/v1/library/*` 与 `/api/v1/books/:bookId/reference-blueprint` 路由，覆盖参考书手动创建、TXT/MD/EPUB 导入、CSV/JSON 书单批量导入、样章按需阅读、AI 一键拆书、蓝图编辑/删除及书籍绑定；并接入 `routes/chapter-ai.ts` 使章内上下文预览与流式写作自动注入绑定蓝图。
4. **Worker 批量流水线蓝图感知（`apps/worker`）**：
   - 扩展 `apps/worker/src/db/workflow-repository.ts` 与 `apps/worker/src/jobs/workflow-job.ts`：每章执行前读取 `book_reference_bindings JOIN reference_blueprints`，将绑定蓝图自动透传给 Mastra 单章批量工作流。
5. **参考书库工作台与写作区联动（`apps/web`）**：
   - 侧边栏新增正式入口「参考书库（`/library`）」，提供「参考书库」与「拆书蓝图库」双视图，支持拖拽/上传 TXT·MD·EPUB、批量粘贴/导入番茄与起点书单 CSV/JSON、在线预览拆章、一键触发 AI 拆书、可视化查看并编辑蓝图，以及一键绑定到书架作品。
   - 在写作工作区 `BookBiblePanel.vue` 展示当前作品挂载的拆书蓝图状态，支持快速切换/解绑并一键跳转 `/library`。

## Capabilities

### New Capabilities
- `reference-library`: 合规参考书库与 AI 拆书蓝图中心（多格式 TXT/MD/EPUB 与书单 CSV/JSON 导入、智能拆章、统一网关 AI 拆书生成黄金三章与文风 DNA 蓝图、蓝图独立持久化与编辑、绑定至作品后自动注入章内 AI 写作与批量流水线上下文）。

### Modified Capabilities
- `workbench-shell`: 侧边主导航扩展为 6 大正式模块（新增「参考书库 `/library`」），同步更新运行期 8 场景用量标签与跨模块联动。

## Impact

- **受影响包**：`packages/shared`、`packages/agents`、`apps/server`、`apps/worker`、`apps/web`（不改动 `infra/`）。
- **数据库变更**：新增 4 张表（`reference_books`、`reference_chapters`、`reference_blueprints`、`book_reference_bindings`），追加幂等迁移 `0005_*.sql`，全库共 18 张表；不破坏现有 `books` 表结构与 DTO。
- **合规与安全红线**：严禁绕过反爬/加密/付费墙爬取外部受版权保护全文；拆书蓝图与上下文注入显式强调原创风格借鉴、禁止抄袭桥段；所有 AI 拆书调用均经 `ModelGateway` 计费审计且错误全链路脱敏。
