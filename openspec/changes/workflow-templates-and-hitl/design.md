# Design: workflow-templates-and-hitl

## 1. 架构总览与向后兼容原则

- **统一引擎，零重复队列**：继续复用现有 BullMQ `novel-workflows` 队列、Redis Pub/Sub `fanxiaoshuo:events:workflows` 与 `workflow_runs` / `workflow_steps` 表，通过 `template` 枚举与增量列扩展支持 4 套流派，不新建第二套队列或工作流表。
- **100% 向后兼容 Change 4**：
  - 数据库新增列全部带默认值或可空（`template = 'standard'`、`blueprint_approved = false`、`approved_at = null`、`blueprint_json = null`、`deslop_report_json = null`）；
  - 未传 `template` 创建批次默认按 `standard` 执行，所有既有测试与客户端零改动通过。
- **原创 Clean-room 原则**：借鉴 `harnessNovel`、`Pagekin 书童`、`oh-story` 的阶段划分与交互理念，所有 Prompt、套话词表、状态机与 UI 文案 100% 原创。

---

## 2. 共享契约冻结（`packages/shared`）

### 2.1 用量场景与错误码扩展
1. `packages/shared/src/constants/runtime.ts`：
   - `USAGE_SCENES` 追加 `chapterDeslop: 'chapter-deslop'`；
   - `USAGE_SCENE_LABELS` 追加 `'chapter-deslop': '去 AI 味精修'`（全站共 9 场景）。
2. `packages/shared/src/errors.ts`：
   - 新增 `REFERENCE_BLUEPRINT_REQUIRED` → HTTP `409`。

### 2.2 工作流常量扩展（`packages/shared/src/constants/workflows.ts`）
- `WORKFLOW_TEMPLATES = ['standard', 'deconstruct_imitate', 'blueprint_hitl', 'viral_deslop'] as const`
  - `WORKFLOW_TEMPLATE_LABELS`:
    - `standard`: `'标准写书流水线'`
    - `deconstruct_imitate`: `'拆书仿写分段流'`
    - `blueprint_hitl`: `'蓝图人审协同流'`
    - `viral_deslop`: `'爆款节奏与去 AI 味流'`
  - `WORKFLOW_TEMPLATE_DEFINITIONS`: 声明式元数据数组（每项含 `id`, `name`, `tagline`, `description`, `requiresBlueprint`, `supportsApprovalGate`, `enablesDeslopByDefault`, `defaultMode`）。
- `WORKFLOW_RUN_STATUSES` 追加 `'awaiting_approval'`（标签 `'待人工审核蓝图'`，非终态！）。
- `WORKFLOW_STEP_STAGES` 追加：
  - `'blueprint_ready'`（`'蓝图待审核'`）
  - `'segmenting'`（`'分段成文'`）
  - `'refining'`（`'片段精修'`）
  - `'deslopping'`（`'去 AI 味精修'`）
- `WORKFLOW_EVENT_TYPES` 追加 `'workflow.awaiting_approval'`，并补齐 `WORKFLOW_STATUS_TO_EVENT_TYPE.awaiting_approval`。
- 分段常量：`DEFAULT_WORKFLOW_SEGMENT_COUNT = 3`、`MIN_WORKFLOW_SEGMENT_COUNT = 2`、`MAX_WORKFLOW_SEGMENT_COUNT = 4`。

### 2.3 确定性中文 AI 套话扫描器（`packages/shared/src/utils/deslop.ts`）
- `DEFAULT_AI_CLICHE_PATTERNS`：内置 36 个高频中文网文 AI 腔表达（`不由得`、`眼中闪过一丝`、`嘴角勾起一抹`、`空气仿佛凝固`、`时间仿佛静止`、`深吸一口气`、`心中暗道`、`不仅如此`、`与此同时`、`值得注意的是`、`总而言之`、`换句话说`、`毫不犹豫`、`丝毫没有`、`刹那间`、`电光火石之间`、`一股难以言喻`、`仿佛在诉说着`、`如同一道闪电`、`宛如`、`犹如`、`微微一笑`、`瞳孔骤缩`、`倒吸一口凉气`、`缓缓开口`、`沉声说道`、`眉头微皱`、`眼神微冷`、`嘴角微扬`、`心头一震`、`浑身一震`、`暗暗下定决心`、`不由分说`、`不禁感叹`、`一时间`、`令人惊叹`）。
- `scanAiCliches(text: string, extraForbidden?: readonly string[]): AiClicheScanResult`：
  - 合并去重词表（过滤空串与单字误伤项），精确统计每词命中次数与总命中数 `totalMatches`、命中词表 `uniqueCliches`、千字密度 `clicheDensityPer1k`、洁净度评分 `aiFlavorScore`（0–100 整数：零命中为 100，按总命中数与千字密度确定性扣分，下限 0）。

### 2.4 工作流 Schema 扩展（`packages/shared/src/schemas/workflow.ts`）
- `workflowTemplateDefinitionSchema` / `workflowTemplatesResponseSchema`（`{ templates }`）
- `chapterBlueprintSchema`（`strictObject`）：
  - `chapterGoal`: string (<= 600, default `''`)
  - `sceneBeats`: string[] (1..6, each <= 600)
  - `coreConflict`: string (<= 600, default `''`)
  - `turningPoint`: string (<= 600, default `''`)
  - `foreshadowingHooks`: string[] (<= 8, each <= 300, default `[]`)
  - `characterStates`: string[] (<= 10, each <= 300, default `[]`)
  - `endingHook`: string (<= 600, default `''`)
- `workflowDeslopReportSchema`（`strictObject`）：
  - `applied`: boolean
  - `beforeClicheCount`: nonNegativeInt
  - `afterClicheCount`: nonNegativeInt
  - `matchedCliches`: string[] (<= 30, each <= 120, default `[]`)
  - `scoreBefore`: int 0..100
  - `scoreAfter`: int 0..100
- `workflowRunConfigSchema` 新增带默认值的可选配置：
  - `template: workflowTemplateSchema.default('standard')`
  - `referenceBlueprintId: uuidSchema.nullable().default(null)`
  - `platformFlavor: referencePlatformSchema.nullable().default(null)`
  - `enableDeslop: z.boolean().default(false)`
  - `segmentCount: z.number().int().min(2).max(4).default(3)`
- `workflowRunSummaryDtoSchema` 新增：`template`、`blueprintApproved`、`approvedAt`。
- `workflowStepDtoSchema` 新增：`blueprint: chapterBlueprintSchema.nullable()`、`deslopReport: workflowDeslopReportSchema.nullable()`。
- 新增请求 Schema：
  - `updateWorkflowStepBlueprintSchema`: `strictObject({ blueprint: chapterBlueprintSchema })`
  - `approveWorkflowRunSchema`: `strictObject({ maxCostUsd: ...optional() })`
- `workflowRunListQuerySchema` 新增可选 `template` 筛选。

---

## 3. 数据库增量迁移（`apps/server` · `0006_*.sql`）

仅对 `workflow_runs` 与 `workflow_steps` 做零破坏增量 `ALTER TABLE`（全库保持 18 张核心表）：

1. **`workflow_runs`** 新增 3 列：
   - `template` `text NOT NULL DEFAULT 'standard'`
   - `blueprint_approved` `boolean NOT NULL DEFAULT false`
   - `approved_at` `timestamp with time zone`（nullable）
2. **`workflow_steps`** 新增 2 列：
   - `blueprint_json` `jsonb`（nullable）
   - `deslop_report_json` `jsonb`（nullable）

*(Server Drizzle Schema 与 Worker 原生 `pg` SQL 列名 100% 对齐上述 5 列。)*

---

## 4. `packages/agents` 多模板单章执行设计

1. **`packages/agents/src/prompts/workflow-templates.ts`**：
   - `buildStructuredBlueprintPrompts(input)` & `parseStructuredBlueprint(rawText, fallbackTitle)`：产出结构化 `ChapterBlueprint`（含 JSON 代码块抽取与纯文本兜底，100% 通过 `chapterBlueprintSchema.parse`），以及 `formatChapterBlueprintAsOutline(blueprint)` 将结构化蓝图渲染为写手可直接执行的章节细纲文本。
   - `buildSegmentDraftPrompts(input)`：按 `beatIndex / totalBeats` 携带已写前文尾部（~800 字）、当前节拍目标、字数配额、参考蓝图文风 DNA 与平台风味约束。
   - `buildSegmentRefinePrompts(input)`：对拼接后的多拍初稿做一次过渡平滑与节奏统一精修（不改变核心事件，杜绝重复衔接句）。
   - `buildPlatformFlavorDirective(platformFlavor)`：为 `fanqie` / `qidian` / `jjwxc` / `zongheng` 提供差异化节奏约束。
   - `buildDeslopPrompts(input)`：列出 `scanAiCliches` 精确命中的套话清单 + 蓝图 `forbiddenCliches` + 平台风味，要求在不改动剧情事实与人名的前提下消除 AI 味，改写为鲜活口语与具体动作细节。
2. **扩展 `packages/agents/src/workflows/batch-chapter-workflow.ts`**：
   - `BatchChapterWorkflowInput` 新增可选字段：
     - `phase?: 'full' | 'blueprint_only' | 'draft_from_blueprint'`（默认 `'full'`）
     - `approvedBlueprint?: ChapterBlueprint | null`
   - `BatchChapterWorkflowOutput` 新增字段：
     - `plannedBlueprint: ChapterBlueprint | null`
     - `deslopReport: WorkflowDeslopReport | null`
   - 4 套模板执行分支：
     - **`standard`**：保持 Change 4 原有行为；若 `config.enableDeslop === true` 则在审稿通过后额外跑去 AI 味精修。
     - **`blueprint_hitl`**：
       - `phase === 'blueprint_only'`：`plan-outline` 调用 `showrunner` 生成 `plannedBlueprint` 与 `plannedOutline` → `notifyStage('blueprint_ready')`；`draft-and-review` 与 `extract-summary` 短路退出（零正文消耗）。
       - `phase === 'draft_from_blueprint'`：`plan-outline` 跳过模型调用直接采用 `approvedBlueprint`；`draft-and-review` 按确认蓝图起草（+ 审稿返工 + 可选去味）→ `extract-summary`。
     - **`deconstruct_imitate`**：
       - `plan-outline` 调用 `showrunner` 产出 `segmentCount` 拍结构化 `plannedBlueprint`；
       - `draft-and-review` 在 `segmenting` 阶段按拍串行调用 `writer`（每拍前均检 `shouldStop` 与最新 `budgetContext`）→ 在 `refining` 阶段做一次衔接精修 → 可选审稿返工与去味 → `extract-summary`。
     - **`viral_deslop`**：
       - 规划与起草阶段自动注入 `buildPlatformFlavorDirective(config.platformFlavor ?? referenceBlueprint?.platformFlavor ?? 'fanqie')`；
       - 在 `draft-and-review` 末尾强制（或按 `enableDeslop`）执行 `scanAiCliches` → 通知 `deslopping` → 调用 `writer`（`scene: USAGE_SCENES.chapterDeslop`）→ 复扫生成 `deslopReport` → `extract-summary`。

---

## 5. Server 与 Worker HITL 状态机

- **新增 REST 端点（`apps/server/src/routes/workflows.ts`）**：
  1. `GET /api/v1/workflows/templates` → `workflowTemplatesResponseSchema`（4 套模板）。
  2. `PATCH /api/v1/workflows/runs/:runId/steps/:stepId/blueprint` → 仅允许 `run.status` 为 `awaiting_approval` 或 `paused`（否则 `409 WORKFLOW_INVALID_STATE`），更新 `workflow_steps.blueprint_json`，返回 `200 WorkflowStepDto`。
  3. `POST /api/v1/workflows/runs/:runId/approve` → 仅允许 `run.status === 'awaiting_approval'`（否则 `409 WORKFLOW_INVALID_STATE`）；支持可选上调 `maxCostUsd`（仍超预算返 `402 BUDGET_EXCEEDED`）；校验成文所需角色绑定；单事务置 `blueprint_approved = true`、`approved_at = now()`、`status = 'queued'`、保持 `blueprint_json` 不变并将 `pending` 步骤阶段复位为 `idle`；以全新动态 jobId 入队 BullMQ 并广播 `workflow.queued`，返回 `200 WorkflowRunDetailDto`。
- **Worker Phase A / Phase B（`apps/worker/src/jobs/workflow-job.ts`）**：
  - 加载蓝图优先级：`run.config.referenceBlueprintId` 非空时按 ID 从 `reference_blueprints` 加载，否则回退加载 `book_reference_bindings`。
  - 若 `run.template === 'blueprint_hitl' && !run.blueprintApproved`：
    - 仅遍历 `step.blueprint === null` 且未完成的步骤，以 `phase: 'blueprint_only'` 调用单章工作流；
    - 每步成功后调用 `store.markStepBlueprintReady(runId, step.id, ...)` 落盘 `blueprint_json`、阶段置 `blueprint_ready` 并累加已花 Token/费用（同时可选回写 `chapter_summaries.outline`）；
    - 若全批无暂停/取消/预算熔断且所有步骤均已产出蓝图，调用 `store.markRunAwaitingApproval(runId)`，广播 `workflow.awaiting_approval` 并安全返回！
  - 若进入成文阶段（`blueprintApproved === true` 或其它 3 套模板）：
    - 透传 `phase: run.template === 'blueprint_hitl' ? 'draft_from_blueprint' : 'full'` 与 `approvedBlueprint: step.blueprint`；
    - 单章完成后在 `markStepCompleted` 一并落盘 `blueprint` 与 `deslopReport`。
  - 终态/阻塞态保护：`run.status === 'awaiting_approval'` 时若收到重复投递任务，Worker 安全跳过不重复执行。

---

## 6. 前端 `/workflows` 升级（`apps/web`）

- **`CreateWorkflowModal.vue`**：顶部 4 套模板卡片选择器 + 动态模板专属配置（`deconstruct_imitate` 必选蓝图与分段数、`blueprint_hitl` 人工门禁说明、`viral_deslop` 平台风味与去 AI 味开关）。
- **`WorkflowRunDetail.vue` + `StepBlueprintModal.vue`**：
  - 顶部展示模板徽标与 `awaiting_approval` 审核条（含可选上调预算与一键「批准蓝图并开始成文」按钮）；
  - 每个步骤行展示：阶段徽标（含 `蓝图待审核` / `分段成文` / `片段精修` / `去 AI 味精修`）、蓝图预览与「编辑蓝图」按钮（弹出 `StepBlueprintModal.vue` 可视化编辑目标/节拍/冲突/转折/伏笔/人物状态/章尾钩子并保存）、以及去 AI 味对比徽标（`AI 腔 N → M · 洁净度 X → Y` + 命中词展示）。
