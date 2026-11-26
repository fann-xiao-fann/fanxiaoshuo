# Tasks: workflow-templates-and-hitl

> 执行依赖与并行说明：
> - **Wave 1**（任务组 1，`[shared]`）先行锁定 4 套工作流模板常量、状态/阶段/事件枚举、结构化蓝图与去味报告 Schema、确定性 AI 套话扫描器 `scanAiCliches` 与第 9 用量场景并合入 `main`。
> - **Wave 2**（任务组 2 `[agents]` 与任务组 3 `[web]`）在 Wave 1 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 3**（任务组 4 `[server]` 与任务组 5 `[worker]`）在 Wave 2 的 `[agents]` 合入后通过两个独立 `git worktree` **并行开发**。
> - **Wave 4**（任务组 6，集成验收）合流全仓验证、真实 Docker PostgreSQL 幂等迁移（`0006_*.sql`）、真实 Server + Worker + Redis + PG + Mock OpenAI + Vite 端到端冒烟验证（完整跑通 `blueprint_hitl` 审核放行 + `deconstruct_imitate` 3 拍分段 + `viral_deslop` 去味对比）并更新文档。

## 1. 共享契约与确定性去 AI 味扫描器（Wave 1 · 串行先行）

- [x] 1.1 `[shared]` 扩展 `packages/shared/src/constants/runtime.ts`（新增 `USAGE_SCENES.chapterDeslop` 与第 9 项标签 `'去 AI 味精修'`）、`packages/shared/src/errors.ts`（新增 `REFERENCE_BLUEPRINT_REQUIRED` 409）与 `packages/shared/src/constants/workflows.ts`（新增 `WORKFLOW_TEMPLATES`、`WORKFLOW_TEMPLATE_LABELS`、`WORKFLOW_TEMPLATE_DEFINITIONS`、`awaiting_approval` 状态/事件、`blueprint_ready` / `segmenting` / `refining` / `deslopping` 阶段、分段数量常量）。
- [x] 1.2 `[shared]` 新增 `packages/shared/src/utils/deslop.ts`（内置 36+ 高频中文 AI 套话词表与确定性扫描器 `scanAiCliches`），扩展 `packages/shared/src/schemas/workflow.ts`（新增 `chapterBlueprintSchema`、`workflowDeslopReportSchema`、`workflowTemplatesResponseSchema`、`updateWorkflowStepBlueprintSchema`、`approveWorkflowRunSchema`，向后兼容扩展 `workflowRunConfigSchema`、`workflowRunSummaryDtoSchema`、`workflowStepDtoSchema` 与 `workflowRunListQuerySchema`），从 `packages/shared/src/index.ts` 导出并补齐单元测试。

## 2. 多模板 Mastra 单章编排与去味 Prompt 引擎（Wave 2 · 可与任务组 3 并行）

- [x] 2.1 `[agents]` 新增 `packages/agents/src/prompts/workflow-templates.ts`：实现原创中文结构化章节蓝图 Prompt + 容错解析（`buildStructuredBlueprintPrompts` / `parseStructuredBlueprint` / `formatChapterBlueprintAsOutline`）、分段起草与衔接精修 Prompt（`buildSegmentDraftPrompts` / `buildSegmentRefinePrompts`）、平台风味指令（`buildPlatformFlavorDirective`）与定向去 AI 味 Prompt（`buildDeslopPrompts`），补齐单元测试。
- [x] 2.2 `[agents]` 升级 `packages/agents/src/workflows/batch-chapter-workflow.ts` 并导出新类型：支持 `phase`（`full` / `blueprint_only` / `draft_from_blueprint`）与 `approvedBlueprint`，落地 `deconstruct_imitate` 多拍分段成文 + 精修、`blueprint_hitl` 纯蓝图规划与按确认蓝图起草、`viral_deslop` 扫描→`chapter-deslop` 精修→复扫生成 `deslopReport`，全程透传 `BudgetContext` 与安全断点，补齐单元测试覆盖全部 4 套模板与预算熔断。

## 3. 前端多模板控制台、蓝图人审与去味可视化（Wave 2 · 可与任务组 2 并行）

- [x] 3.1 `[web]` 扩展 `apps/web/src/api/workflows.ts`（新增 `listTemplates`、`updateStepBlueprint`、`approveRun` 及 `template` 筛选）与 `apps/web/src/stores/workflows.ts`（支持模板目录加载、模板筛选、`awaiting_approval` SSE 事件合并、在线保存章节蓝图与一键批准放行），更新 Store 单元测试。
- [x] 3.2 `[web]` 升级 `apps/web/src/components/workflows/CreateWorkflowModal.vue`（4 套模板可视化卡片选择、参考蓝图下拉与 `/library` 引导、分段数/平台风味/去味开关）、新增 `apps/web/src/components/workflows/StepBlueprintModal.vue`（结构化章节蓝图在线编辑弹窗）、升级 `apps/web/src/components/workflows/WorkflowRunDetail.vue` 与 `WorkflowsView.vue`（`awaiting_approval` 审核条与批准按钮、步骤蓝图卡片、去 AI 味前后对比徽标、模板筛选与新阶段标签），确保 `typecheck` / `test` / `build` 全绿。

## 4. 服务端增量迁移与 HITL 审核接口（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 5 并行）

- [x] 4.1 `[server]` 在 `apps/server/src/db/schema.ts` 为 `workflow_runs` 新增 `template` / `blueprint_approved` / `approved_at` 列、为 `workflow_steps` 新增 `blueprint_json` / `deslop_report_json` 列，执行 `drizzle-kit generate` 生成 `0006_*.sql` 迁移（更新 `migration.test.ts`），同步更新 `WorkflowRunRepository`、Drizzle 实现、内存实现与 DTO 映射。
- [x] 4.2 `[server]` 扩展 `apps/server/src/routes/workflows.ts`：新增 `GET /workflows/templates`、`PATCH /workflows/runs/:runId/steps/:stepId/blueprint`、`POST /workflows/runs/:runId/approve` 三个接口，补充 `deconstruct_imitate` 缺蓝图 `409 REFERENCE_BLUEPRINT_REQUIRED` 前置校验、`viral_deslop` 默认参数归一、`awaiting_approval` 活跃态删改保护与 `?template=` 筛选，补齐 `app.inject()` 集成测试。

## 5. Worker 两阶段门禁与多模板执行（Wave 3 · 依赖 Wave 2 `[agents]`，可与任务组 4 并行）

- [x] 5.1 `[worker]` 扩展 `apps/worker/src/db/workflow-repository.ts` 与 `apps/worker/src/jobs/workflow-job.ts`：读取新列（`template` / `blueprint_approved` / `blueprint_json` / `deslop_report_json`）、支持按 `config.referenceBlueprintId` 优先加载蓝图、实现 `markStepBlueprintReady` 与 `markRunAwaitingApproval`、在 `workflow-job.ts` 落地 `blueprint_hitl` Phase A（生成全批蓝图后广播 `workflow.awaiting_approval` 安全收敛）与 Phase B（跳过重规划按确认蓝图成文），并在 `markStepCompleted` 落盘 `blueprint` 与 `deslopReport`，补齐单元测试确保 `typecheck` / `test` / `build` 全绿。

## 6. 全仓集成验收与文档更新（Wave 4 · 集成检查）

- [x] 6.1 `[shared][agents][server][worker][web]` 合流所有分支并清理 Worktree，执行跨包缝隙审计（校验 Server Drizzle `0006_*.sql`、Worker 原生 `pg` SQL、Agents 4 模板与前端 API 100% 一致），运行 `pnpm typecheck`、`pnpm test`、`pnpm build` 与真实 Docker PostgreSQL 幂等迁移 `pnpm db:migrate` x2。
- [x] 6.2 `[server][worker][web]` 启动本地 Mock OpenAI 兼容服务器 + 真实 Fastify Server + 真实 BullMQ Worker + 真实 Docker PostgreSQL/Redis + Vite 前端，执行端到端冒烟验证（获取 4 模板目录 → 校验 `deconstruct_imitate` 缺蓝图返回 `409 REFERENCE_BLUEPRINT_REQUIRED` → 跑通 `blueprint_hitl` Phase A 自动停在 `awaiting_approval` 并收到 SSE 帧 → `PATCH` 修改第 1 章蓝图并 `POST /approve` 放行 Phase B，验证 `writer` 收到修改后的蓝图内容且未重跑 `showrunner` → 跑通 `deconstruct_imitate` 3 拍分段起草 + 精修并校验 SSE `segmenting`/`refining` 帧 → 跑通 `viral_deslop` 验证 `chapter-deslop` 用量落盘与 `deslopReport` 命中数大幅下降 → 清理全部测试数据零污染），更新 `README.md`。

## Workflow follow-up

- Run `/openspec-verify-change` to verify implementation against all Change 7 specs and design requirements.
- Archive the change after user review and approval.
