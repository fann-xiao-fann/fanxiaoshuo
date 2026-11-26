# Proposal: workflow-templates-and-hitl

## Why

「梵小说」Change 4 交付了标准多 Agent 批量写书流水线（`outline_only` / `write_chapters` / `full_pipeline`），Change 6 交付了合规参考书库与 AI 拆书蓝图中心。但在长篇网文深度创作中，单一全自动流水线仍面临三大常见痛点：

1. **单次整章生成易虎头蛇尾**：3,000 字章节一口气生成容易中后段失焦、无法精准贴合拆书蓝图的节拍（参考 `harnessNovel` 的拆书分段精修思想）；
2. **全自动跑偏后返工成本高**：作者希望先批量审阅并微调每一章的剧情蓝图（核心冲突、转折、伏笔、人物状态、章尾钩子），确认方向后再一键放行成文（参考 `Pagekin 书童` 的蓝图人审 Run Sheet 门禁思想）；
3. **大模型行文易带机械「AI 味」**：高频出现「不由得」「眼中闪过一丝」「空气仿佛凝固」「总而言之」等套话，且不同平台（番茄/起点/晋江/纵横）节奏偏好差异显著（参考 `oh-story` 的平台风味与独立 Deslop 去 AI 味思想）。

本变更将现有批量流水线升级为 **可插拔多流派工作流模板引擎**，在 100% 兼容既有 `standard` 模式、统一 `ModelGateway` 计量与预算熔断的前提下，原生新增 3 套 Clean-room 原创工作流模板及完整的人工审核门禁与去 AI 味精修闭环。

## What Changes

1. **共享契约与确定性 AI 套话扫描器（`packages/shared`）**：
   - 新增 `USAGE_SCENES.chapterDeslop`（`chapter-deslop` / `'去 AI 味精修'`，全站共 9 个用量场景）与错误码 `REFERENCE_BLUEPRINT_REQUIRED`（`409`）。
   - 扩展 `packages/shared/src/constants/workflows.ts` 与 `schemas/workflow.ts`：定义 4 大工作流模板 `WORKFLOW_TEMPLATES`（`standard` / `deconstruct_imitate` / `blueprint_hitl` / `viral_deslop`）及声明式元数据 `WORKFLOW_TEMPLATE_DEFINITIONS`；新增运行态 `awaiting_approval`、步骤阶段 `blueprint_ready` / `segmenting` / `refining` / `deslopping`、事件 `workflow.awaiting_approval`；新增结构化章节蓝图 `chapterBlueprintSchema`、去 AI 味报告 `workflowDeslopReportSchema`、蓝图编辑与批准放行请求 Schema。
   - 新增纯函数确定性中文 AI 套话扫描器 `packages/shared/src/utils/deslop.ts`（`scanAiCliches`），覆盖 35+ 高频 AI 腔词汇并支持叠加参考蓝图的 `forbiddenCliches`，输出命中统计与 0–100 洁净度评分。
2. **多模板 Mastra 单章编排与去味引擎（`packages/agents`）**：
   - 新增 `packages/agents/src/prompts/workflow-templates.ts`：实现结构化章节蓝图生成/解析、`deconstruct_imitate` 三段式场景起草与衔接精修 Prompt、`viral_deslop` 平台风味指令与定向去 AI 味重写 Prompt（全部 Clean-room 原创中文）。
   - 升级 `packages/agents/src/workflows/batch-chapter-workflow.ts`：支持 `template` 分发与 `phase`（`full` / `blueprint_only` / `draft_from_blueprint`），实现 `blueprint_hitl` 两阶段解耦、`deconstruct_imitate` 分段成文与精修、`viral_deslop` 扫描→精修→复扫闭环，所有调用全程透传 `BudgetContext` 与安全断点。
3. **服务端迁移、模板目录与 HITL 审核接口（`apps/server`）**：
   - 扩展 `workflow_runs`（`template`、`blueprint_approved`、`approved_at`）与 `workflow_steps`（`blueprint_json`、`deslop_report_json`），生成 `0006_*.sql` 增量迁移（完全向后兼容既有行）。
   - 新增 3 个接口：`GET /api/v1/workflows/templates`（模板目录）、`PATCH /api/v1/workflows/runs/:runId/steps/:stepId/blueprint`（在线修改章节蓝图）、`POST /api/v1/workflows/runs/:runId/approve`（批准蓝图并重新入队进入成文阶段）；强化创建前置校验（`deconstruct_imitate` 必须具备参考蓝图，缺失返回 `409 REFERENCE_BLUEPRINT_REQUIRED`）。
4. **Worker 两阶段门禁与多模板执行（`apps/worker`）**：
   - 扩展 `workflow-repository.ts` 与 `workflow-job.ts`：支持按 `run.config.referenceBlueprintId` 优先加载快照蓝图；支持 `blueprint_hitl` Phase A 批量产出蓝图后自动收敛为 `awaiting_approval` 并推送 SSE 事件，批准后进入 Phase B 严格按人工确认蓝图成文；持久化每步 `blueprint_json` 与 `deslop_report_json`。
5. **前端工作流模板选择、蓝图审核与去味可视化（`apps/web`）**：
   - 升级 `CreateWorkflowModal.vue`（4 模板可视化卡片选择、参考蓝图/分段数/平台风味/去 AI 味动态配置）、`WorkflowsView.vue`（模板筛选与徽标）及 `WorkflowRunDetail.vue`（`awaiting_approval` 醒目审核横幅、逐章蓝图可视化与在线编辑弹窗、一键「批准蓝图并开始成文」、去 AI 味命中前后对比徽标）。

## Capabilities

### New Capabilities
- `workflow-templates`: 可插拔多流派批量工作流模板引擎，原生提供标准流（`standard`）、拆书仿写分段流（`deconstruct_imitate`）、蓝图人审协同流（`blueprint_hitl` + `awaiting_approval` 门禁与在线编辑批准）与爆款节奏去 AI 味流（`viral_deslop` + 确定性扫描/精修对比报告）。

## Impact

- **受影响包**：`packages/shared`、`packages/agents`、`apps/server`、`apps/worker`、`apps/web`（不改动 `infra/`）。
- **数据库变更**：增量 `ALTER TABLE` 扩展 `workflow_runs` 与 `workflow_steps`，生成 `0006_*.sql` 幂等迁移，全库保持 18 张核心表，既有 `standard` 批次零破坏性变更。
- **预算与安全红线**：分段成文、蓝图规划、去 AI 味精修等全部新增模型调用均经 `ModelGateway` 落盘 `llm_usage_logs` 并受同一 `maxCostUsd` 预算熔断与安全留底快照保护。
