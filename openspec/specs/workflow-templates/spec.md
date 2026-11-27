# workflow-templates Specification

## Purpose

将「梵小说」批量写书流水线升级为可插拔多流派工作流模板引擎，在保持既有 `standard` 标准流完全兼容的基础上，提供拆书仿写分段流（`deconstruct_imitate`）、蓝图人审协同流（`blueprint_hitl` + `awaiting_approval` 审核门禁）与爆款节奏去 AI 味专精流（`viral_deslop` + 确定性 AI 腔扫描与精修报告），满足不同题材与创作习惯的高质量长篇连载需求。

## Requirements

### Requirement: 声明式工作流模板目录与创建前置校验
The system SHALL expose a declarative catalog of 4 workflow templates (`standard`, `deconstruct_imitate`, `blueprint_hitl`, `viral_deslop`) via `GET /api/v1/workflows/templates`, accept `template` and template-specific options (`referenceBlueprintId`, `platformFlavor`, `enableDeslop`, `segmentCount`) when creating a workflow run, and MUST enforce template preconditions before creating chapters or enqueueing jobs.

#### Scenario: 获取全部 4 套工作流模板目录
- **WHEN** 客户端请求 `GET /api/v1/workflows/templates`
- **THEN** 服务端返回 4 套内置模板的完整元数据（`id`、`name`、`tagline`、`description`、`requiresBlueprint`、`supportsApprovalGate`、`enablesDeslopByDefault`、`defaultMode`），且默认模板 `standard` 与既有批量任务 100% 向后兼容

#### Scenario: 拆书仿写分段流缺少参考蓝图时拒绝创建
- **WHEN** 用户以 `template: 'deconstruct_imitate'` 创建批次，既未指定 `referenceBlueprintId`，目标书籍也未绑定任何参考拆书蓝图
- **THEN** 服务端在建章与写入批次之前拒绝请求，返回 `409 REFERENCE_BLUEPRINT_REQUIRED`

### Requirement: 拆书仿写分段流（分段起草与衔接精修）
The system SHALL execute `deconstruct_imitate` runs by grounding chapter planning in the resolved `ReferenceBlueprint`, drafting each chapter sequentially across `segmentCount` (2–4, default 3) narrative beats under stage `segmenting` with cumulative tail continuity, fusing transitions under stage `refining`, and honoring budget circuit-breakers and stop checkpoints between every beat.

#### Scenario: 按 3 个叙事节拍分段起草并精修为连贯正文
- **WHEN** Worker 消费一个绑定了参考蓝图的 `deconstruct_imitate` 批次（`segmentCount: 3`）
- **THEN** 每章依次完成结构化蓝图拆拍（`planning`）→ 按 3 个节拍串行成文（`segmenting`，每段自动携带前段结尾与蓝图文风 DNA）→ 衔接精修（`refining`）→ 可选审稿返工与摘要提炼，最终先留底 `source: 'ai'` 快照再写回正文

#### Scenario: 分段成文途中触及预算上限或暂停请求时安全收敛
- **WHEN** 第 2 拍起草前检测到已触及 `maxCostUsd` 或用户发起暂停
- **THEN** Worker 在当前安全断点立即中止后续节拍调用，将已消耗的增量费用回记到批次账本并收敛为 `paused`（`BUDGET_EXCEEDED` 或 `USER_PAUSED`）

### Requirement: 蓝图人审协同流（两阶段审核门禁与在线编辑批准）
The system SHALL execute `blueprint_hitl` runs in two decoupled phases: Phase A plans structured `ChapterBlueprint` objects for all target chapters without drafting prose and transitions the run to `awaiting_approval`; users MAY edit any step's blueprint via `PATCH /api/v1/workflows/runs/:runId/steps/:stepId/blueprint` and MUST explicitly approve via `POST /api/v1/workflows/runs/:runId/approve` to unlock Phase B chapter drafting.

#### Scenario: 第一阶段生成全批章节蓝图后自动暂停进入待审核门禁
- **WHEN** 用户创建包含 2 章的 `blueprint_hitl` 批次并由 Worker 执行第一阶段
- **THEN** Worker 仅调用 `showrunner` 为两章生成结构化 `ChapterBlueprint`（含 `chapterGoal`、`sceneBeats`、`coreConflict`、`turningPoint`、`foreshadowingHooks`、`characterStates`、`endingHook`）并落盘 `workflow_steps.blueprint_json`（阶段 `blueprint_ready`），不发起任何正文 `writer` 调用，随后将批次置为 `awaiting_approval` 并广播 `workflow.awaiting_approval` SSE 事件

#### Scenario: 作者在线编辑章节蓝图并批准放行进入成文阶段
- **WHEN** 批次处于 `awaiting_approval`，作者通过 `PATCH /api/v1/workflows/runs/:runId/steps/:stepId/blueprint` 修改第 1 章的转折点与章尾钩子，随后调用 `POST /api/v1/workflows/runs/:runId/approve`
- **THEN** 服务端标记 `blueprintApproved = true`、记录 `approvedAt` 并重新入队；Worker 执行第二阶段时跳过 `showrunner` 重新拆蓝图，严格按照作者修改后的蓝图逐章成文并完成批次

#### Scenario: 非待审核态禁止批准且待审核态受活跃批次删除保护
- **WHEN** 用户对 `completed` 或 `running` 批次调用 `/approve`，或试图 `DELETE` 处于 `awaiting_approval` 状态的批次
- **THEN** 服务端分别拒绝返回 `409 WORKFLOW_INVALID_STATE` 与 `409 WORKFLOW_RUN_ACTIVE`

### Requirement: 爆款节奏与去 AI 味专精流（扫描与前后对比报告）
The system SHALL provide a deterministic Chinese AI-cliche scanner (`scanAiCliches`) combining built-in cliche patterns with any bound blueprint's `forbiddenCliches`, apply platform flavor pacing instructions (`fanqie` / `qidian` / `jjwxc` / `zongheng`) in `viral_deslop` runs, execute a dedicated `deslopping` rewrite pass through `ModelGateway` under scene `chapter-deslop` when `enableDeslop` is active, and persist before/after `deslopReport` metrics on each completed step.

#### Scenario: 爆款节奏成文后执行去 AI 味精修并记录前后对比报告
- **WHEN** Worker 执行 `viral_deslop`（或开启 `enableDeslop: true`）批次且初稿命中多处 AI 套话（如「不由得」「眼中闪过一丝」「空气仿佛凝固」）
- **THEN** Worker 在进入 `deslopping` 阶段后经 `ModelGateway`（`scene = 'chapter-deslop'`）携带命中词表与平台风味约束定向精修正文，复扫更新洁净度评分并将完整 `deslopReport`（`beforeClicheCount`、`afterClicheCount`、`matchedCliches`、`scoreBefore`、`scoreAfter`、`applied`）持久化至 `workflow_steps.deslop_report_json`

### Requirement: 控制台模板切换、蓝图审核与去味可视化
The system SHALL upgrade the `/workflows` console to support selecting any of the 4 workflow templates with dynamic configuration fields, filtering runs by template, inspecting and inline-editing chapter blueprints during `awaiting_approval`, approving runs in one click, and displaying per-step `deslopReport` cliche reduction badges.

#### Scenario: 在 `/workflows` 完成蓝图审核放行与去味指标查看
- **WHEN** 用户在 `/workflows` 查看处于 `awaiting_approval` 的 `blueprint_hitl` 批次或已完成的 `viral_deslop` 批次
- **THEN** 详情页分别展示醒目的「审核并批准开始成文」操作条与逐章蓝图编辑入口，以及逐章「去 AI 味命中数前后变化与洁净度评分」徽标
