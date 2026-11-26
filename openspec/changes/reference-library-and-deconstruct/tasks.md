# Tasks: reference-library-and-deconstruct

> 执行依赖与并行说明：
> - **Wave 1**（任务组 1，`[shared]`）先行锁定参考书库与拆书蓝图全部契约、错误码、8 场景标签与纯函数拆章/CSV 解析工具并合入 `main`。
> - **Wave 2**（任务组 2 `[agents]` 与任务组 3 `[web]`）在 Wave 1 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 3**（任务组 4 `[server]` 与任务组 5 `[worker]`）在 Wave 2 的 `[agents]` 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 4**（任务组 6，集成验收）合流全仓验证、真实 Docker PostgreSQL 幂等迁移（18 张表）、真实 Server + Worker + Mock OpenAI + Vite 端到端冒烟验证与文档更新。

## 1. 共享契约与解析工具锁定（Wave 1 · 串行先行）

- [ ] 1.1 `[shared]` 扩展 `packages/shared/src/constants/runtime.ts`（新增 `USAGE_SCENES.bookDeconstruct` 与 `USAGE_SCENE_LABELS` 第 8 项 `'AI 拆书'`）与 `packages/shared/src/errors.ts`（新增 `REFERENCE_BOOK_NOT_FOUND`、`REFERENCE_CHAPTER_NOT_FOUND`、`REFERENCE_BLUEPRINT_NOT_FOUND`、`REFERENCE_IMPORT_INVALID` 及 HTTP 状态码映射），新增 `packages/shared/src/constants/library.ts` 定义平台风味、来源类型、编码选项与安全上限常量。
- [ ] 1.2 `[shared]` 新增 `packages/shared/src/schemas/library.ts`、`packages/shared/src/utils/reference-import.ts` 并从 `packages/shared/src/index.ts` 导出：定义参考书、样章、拆书蓝图 `ReferenceBlueprintData`、导入/拆书/更新/绑定全部 Zod v4 `strictObject` 契约，实现中文章节智能切分 `splitReferenceTextChapters` 与 RFC4180 书单 CSV 解析器 `parseReferenceCatalogCsv`，补齐单元测试。

## 2. AI 拆书引擎与上下文蓝图注入（Wave 2 · 可与任务组 3 并行）

- [ ] 2.1 `[agents]` 新增 `packages/agents/src/prompts/deconstruct.ts` 与 `packages/agents/src/library/deconstruct-reference-book.ts`：实现原创中文 AI 拆书 Prompt（明确禁止照搬原著人名与桥段）、结构化 JSON 解析与安全兜底，以及经 `ModelGateway`（`scene = 'book-deconstruct'`）执行的 `deconstructReferenceBook` 函数，从 `packages/agents/src/index.ts` 导出并补齐单元测试。
- [ ] 2.2 `[agents]` 扩展 `packages/agents/src/context/context-assembler.ts`、`packages/agents/src/prompts/batch-workflow.ts` 与 `packages/agents/src/workflows/batch-chapter-workflow.ts`：支持可选 `referenceBlueprint` 蓝图上下文注入（新增预算感知分段 `reference-blueprint`，并透传至批量流水线的 `showrunner` 拆细纲与 `writer` 成文），补齐单元测试确保完全向后兼容。

## 3. 前端参考书库工作台与写作区联动（Wave 2 · 可与任务组 2 并行）

- [ ] 3.1 `[web]` 新增 `apps/web/src/api/library.ts`（并从 `api/index.ts` 导出）与 Pinia Store `apps/web/src/stores/library.ts`：实现参考书列表/导入（TXT·MD / EPUB / CSV·JSON / 手动录入）/详情/单章阅读/删除、AI 拆书、蓝图列表/编辑/删除与作品蓝图绑定客户端及状态管理，补齐 Store 单元测试。
- [ ] 3.2 `[web]` 新增 `apps/web/src/views/LibraryView.vue` 与配套子组件（`apps/web/src/components/library/`：导入弹窗、参考书详情与章节阅读抽屉、AI 拆书弹窗、蓝图可视化详情与编辑/绑定到作品弹窗）及样式 `apps/web/src/styles/library.css`。
- [ ] 3.3 `[web]` 更新 `apps/web/src/router/routes.ts`、`apps/web/src/layouts/WorkbenchLayout.vue` 与 `apps/web/src/router/__tests__/routes.test.ts` 正式上线第 6 个主导航入口「参考书库 `/library`」；并在 `apps/web/src/components/workspace/BookBiblePanel.vue` 增加当前作品「参考风格蓝图」状态条（展示/切换/解绑/跳转 `/library`），确保 `typecheck` / `test` / `build` 全绿。

## 4. 服务端持久化、EPUB/编码解析与接口（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 5 并行）

- [ ] 4.1 `[server]` 在 `apps/server/src/db/schema.ts` 新增 `reference_books`、`reference_chapters`、`reference_blueprints`、`book_reference_bindings` 4 张表及索引，执行 `drizzle-kit generate` 生成 `0005_*.sql` 迁移（更新 `migration.test.ts`），并在 `apps/server/src/repositories/` 新增接口、Drizzle 实现与内存测试仓储，接入 `ServerDependencies` 与 `src/index.ts`。
- [ ] 4.2 `[server]` 新增零外部依赖的 `apps/server/src/services/epub-parser.ts`（Node `zlib` ZIP + OPF + XHTML 提取）与 `apps/server/src/services/text-decoder.ts`（UTF-8 / GB18030 自动解码）、新增 `apps/server/src/routes/library.ts` 实现全部 15 个 REST 端点并挂载至 `buildServer`，同时更新 `apps/server/src/routes/chapter-ai.ts` 自动读取并注入作品绑定蓝图，编写 `app.inject()` 集成测试与 EPUB/编码单测。

## 5. Worker 批量流水线蓝图感知（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 4 并行）

- [ ] 5.1 `[worker]` 扩展 `apps/worker/src/db/workflow-repository.ts` 与 `apps/worker/src/jobs/workflow-job.ts`：在 `loadChapterContextData` 中读取 `book_reference_bindings JOIN reference_blueprints` 并按 `referenceBlueprintDataSchema` 安全归一化，将绑定蓝图透传给 `runtime.runBatchChapterWorkflow`，补齐仓储与任务处理器单元测试，确保 `typecheck` / `test` / `build` 全绿。

## 6. 全仓集成验收与文档更新（Wave 4 · 集成检查）

- [ ] 6.1 `[shared][agents][server][worker][web]` 合流所有分支并清理 Worktree，执行跨包缝隙审计（校验 Server Drizzle SQL、Worker 原生 `pg` SQL、Agents 蓝图注入与前端 API 100% 一致），运行 `pnpm typecheck`、`pnpm test`、`pnpm build` 与真实 Docker PostgreSQL 幂等迁移 `pnpm db:migrate` x2（验证全部 18 张核心表就绪）。
- [ ] 6.2 `[server][worker][web]` 启动本地 Mock OpenAI 兼容服务器 + 真实 Fastify Server + 真实 BullMQ Worker + 真实 Docker PostgreSQL/Redis + Vite 前端，执行端到端冒烟验证（导入 GB18030/UTF-8 TXT 拆章 + 导入标准 EPUB + 批量导入番茄/起点 CSV 书单 → 筛选检索与单章阅读 → 对参考书一键 AI 拆书并校验 `book-deconstruct` 用量落盘 → 编辑蓝图 `promptDirective` → 绑定至作品并验证章内 AI 上下文预览与真实 Worker 批量流水线均注入蓝图指令 → 删除原参考书确认蓝图独立存活 → 校验 Vite `/library` 与代理 → 清理全部测试数据零污染），更新 `README.md`。

## Workflow follow-up

- Run `/openspec-verify-change` to verify implementation against all Change 6 specs and design requirements.
- Archive the change after user review and approval.
