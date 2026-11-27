# 梵小说（FanXiaoshuo）

面向内部批量网文创作的 **AI 工作台**：用一组分工明确的写书 Agent 串起「立项起盘 → 设定集维护 → 拆细纲 → 逐章成文 → 审稿返工 → 校审导出」流水线，并提供模型配置、Token/费用计量与基础设施健康诊断。

> 本仓库为 **pnpm + TypeScript（strict）Monorepo**。现已完整交付 **Change 1–8 全部工作台模块（零占位页，一期 + 二期完整闭环）**：**Change 1**（工作区骨架 / 契约 / 模型配置中心 / 运行期底座 / 工作台外壳）、**Change 2**（书架书库、卷章目录树、TipTap 长文编辑器、历史快照与安全回滚、整本导出）、**Change 3**（Book Bible 设定记忆层、预算感知上下文组装、编辑器内流式 AI 写作与原子 AI 快照留底应用）、**Change 4**（多 Agent 批量写书流水线引擎、审稿返工闭环、预算熔断与 `/workflows` 实时控制台）、**Change 5**（Schema 驱动创作工具盒 `/toolbox`：6 大单点创作工具、作品上下文注入、持久化历史、一键沉淀设定卡/总大纲）、**Change 6**（合规参考书库与 AI 拆书中心 `/library`：本地 TXT·MD·EPUB 智能拆章、番茄/起点风向书单 CSV·JSON 导入、AI 拆书蓝图与自动上下文注入）、**Change 7**（多流派工作流模板引擎与 HITL 人工门禁：标准全链路 / 拆书仿写多拍分段流 / 蓝图人审双阶段门禁流 / 爆款平台风味与去 AI 味流）与 **Change 8**（pgvector 语义向量网关与混合语义召回、动态人物状态与伏笔追踪账本、OpenNovel 风格四阶段深度质检工作流 `deep_audit` 以及番茄/起点平台排版规范导出）。

---

## 一、固定技术栈

| 层 | 技术选型 |
|---|---|
| Monorepo | pnpm workspaces + TypeScript strict（Node.js >= 22，Windows 优先兼容） |
| 共享契约 | `packages/shared`：Zod Schema / DTO / SSE 事件 / 领域枚举 / 统一错误码（唯一真相来源） |
| 前端 | Vue 3 + Vite + Pinia + Vue Router + Naive UI（明暗双主题 + TipTap 长文编辑器） |
| 后端 API | Fastify + Drizzle ORM + PostgreSQL（`pgvector` 镜像） |
| 队列与实时总线 | Redis + BullMQ（并发控制 / 指数退避重试）+ Redis Pub/Sub → SSE |
| AI 编排 | Vercel AI SDK（`ai`、`@ai-sdk/openai-compatible` 及主流 Provider 适配）+ Mastra（Multi-Agent + Durable Workflows） |
| 基础设施 | Docker Compose：`pgvector/pgvector:pg17` + `redis:7-alpine`（健康检查 + 命名卷持久化） |

### 目录结构

```
fanxiaoshuo/
├─ packages/shared/   # 契约包：Zod Schema、DTO、事件与错误码（先行冻结）
├─ packages/agents/   # 统一 LLM 网关（计量/费用/脱敏）+ Mastra 运行时与角色定义
├─ apps/server/       # Fastify REST/SSE API、Drizzle Schema 与迁移
├─ apps/worker/       # BullMQ Worker（冒烟任务 + novel-workflows 批量流水线）、心跳上报与事件广播
├─ apps/web/          # Vue 3 工作台 UI（书架 / 参考书库 / 卷章树 / TipTap 编辑器 / 批量流水线 / 创作工具盒 / 模型配置 / 用量与状态）
├─ infra/             # docker-compose.yml、init-db.sql
└─ openspec/          # 规格（specs）与进行中变更（changes）
```

---

## 二、双层多 AI Agent 架构

### 1）运行期：4 个专业写书角色

| 角色 | 标识 | 职责 |
|---|---|---|
| 总编策划 | `showrunner` | 选题定位、主线与卷章结构、节奏与冲突编排 |
| 设定档案员 | `lorekeeper` | 人物卡 / 世界观 / 章节摘要归一化，防止设定漂移 |
| 执笔写手 | `writer` | 按细纲逐章成文，保持人物口吻与伏笔一致 |
| 审稿质检 | `critic` | 一致性、节奏、水文检测与返工裁决 |

所有模型调用 **必须经 `packages/agents` 的统一 `ModelGateway`**，自动完成 Provider 适配、超时取消、Token 计量、费用估算与用量日志落盘（成功与失败都记录，错误信息脱敏）。前端禁止直接 `fetch` 上游模型接口。

### 2）开发期：多 Coding Agent 协作（`AGENTS.md`）

- **目录所有权**：`openspec/`（Architect）、`packages/shared/`（Contract Owner，跨包改动先行冻结）、`infra/`（Infra）、`apps/server/`（Backend）、`packages/agents/`（AI Pipeline）、`apps/worker/`（Worker）、`apps/web/`（Frontend）。
- **OpenSpec `expanded` 工作流**：`proposal.md` → `specs/` → `design.md` → `tasks.md`，规格审核通过前不写业务代码；验收走 `verify` → `archive`。
- **Git Worktree 并行**：每个 Agent 在独立 worktree 领取互不重叠的任务组：

```bash
# 阶段 1–2 在 feat/<change> 上完成契约与 infra
git worktree add ../fanxiaoshuo-wt-server -b feat/<change>-server feat/<change>
git worktree add ../fanxiaoshuo-wt-web    -b feat/<change>-web    feat/<change>
git worktree add ../fanxiaoshuo-wt-agents -b feat/<change>-agents feat/<change>
git worktree add ../fanxiaoshuo-wt-worker -b feat/<change>-worker feat/<change>

# 合流后清理
git worktree remove ../fanxiaoshuo-wt-server
```

---

## 三、环境要求

- **Node.js >= 22**（`node -v` 校验）
- **pnpm 12.x**（根 `package.json` 声明 `packageManager: pnpm@12.23.0`；建议 `corepack enable`）
- **Docker Desktop**（提供 PostgreSQL + pgvector 与 Redis）
- 首次使用：`pnpm install`

---

## 四、快速启动（照抄即可）

```bash
# 0）安装依赖（仓库根目录执行）
pnpm install

# 1）生成根目录 .env（从 .env.example 复制，并自动生成 APP_ENCRYPTION_KEY）
pnpm env:init

# 2）启动 PostgreSQL(pgvector) + Redis 容器
pnpm docker:up

# 3）执行数据库迁移（创建全部 19 张核心表，含 pgvector 向量列、人物状态与伏笔账本、批量流水线、创作工具盒与参考书库/拆书蓝图表；可重复执行，幂等）
pnpm db:migrate

# 4）同时启动 server + worker + web 开发进程
pnpm dev
```

启动后可访问：

| 服务 | 地址 |
|---|---|
| 工作台前端 | http://127.0.0.1:5173 （书架：`/books`；参考书库：`/library`；写作工作区：`/books/:bookId/:chapterId?`；批量流水线：`/workflows`；创作工具盒：`/toolbox`；模型配置：`/models`；用量与状态：`/runtime`） |
| Fastify API | http://127.0.0.1:3001 |
| 健康检查 | http://127.0.0.1:3001/api/v1/health |
| 用量日志 | http://127.0.0.1:3001/api/v1/usage-logs |
| 运行期 SSE | http://127.0.0.1:3001/api/v1/runtime/events |
| 流水线 SSE | http://127.0.0.1:3001/api/v1/workflows/events |

端口与连接串均可在根目录 `.env` 调整（`API_PORT`、`WEB_PORT`、`DATABASE_URL`、`REDIS_URL`、`WORKER_CONCURRENCY`）。**`.env` 永不入库**；`APP_ENCRYPTION_KEY` 用于 AES-256-GCM 加密 Provider API Key，缺失时服务启动即 fail-fast，更换会导致历史密钥无法解密。

### 首次使用建议流程

1. 打开 `/models`，新增 Provider（上游中转站或官方 API）并填写 API Key（前端仅展示脱敏值）。
2. 在 Provider 下新增对话模型（`chat`）与可选的语义向量模型（`embedding`）并配置输入/输出单价，均可一键测通并落盘用量日志。
3. 为 4 个写书角色绑定默认对话模型，点击「一键测通」验证连通性（语义向量模型会在全书索引与语义召回中自动启用）。
4. 打开 `/runtime` 确认 PG / Redis / Worker 诊断卡片全部绿色，触发一次冒烟任务观察 SSE 状态流转。
5. 打开 `/books` 新建作品 → 进入 `/books/:bookId` 建卷建章 → 在右侧「设定集」维护全书总大纲与 6 类设定卡、在「账本记忆」管理人物状态与伏笔账本、从当前章 AI 校准或一键重建 pgvector 语义索引并测试语义召回、在「本章记忆」编写细纲或提炼摘要 → 在「AI 写作」预览 Token 预算并发起流式生成 → 随时回滚快照或从目录树「导出」纯文本 / Markdown / 番茄小说排版 TXT / 起点中文网排版 TXT。
6. 打开 `/workflows` 点击「新建批量批次」→ 选择 5 套内置流派模板（标准全链路 / 拆书仿写分段流 / 蓝图人审门禁流 / 爆款去 AI 味流 / 深度四阶质检流 `deep_audit`）、目标作品与章节（或按卷自动建章）与 `maxCostUsd` 费用熔断上限 → 实时观察逐章阶段流转（含 `editing` / `reconciling`）、五维审校评分卡与去 AI 味前后对比徽标；选择「蓝图人审门禁流」时自动停在 `awaiting_approval` 供在线微调后一键批准放行。
7. 打开 `/toolbox`（或在写作工作区「设定集」面板点击「工具盒生成」携带当前书籍上下文直达）→ 选择书名简介、人物卡、世界观势力、金手指、剧情钩子或片段质检 6 大内置工具，`Ctrl/Cmd+Enter` 一键生成结构化卡片，直接「存为设定卡」或「写入全书大纲」，并在「创作历史」随时回看与清理。
8. 打开 `/library`（合规参考书库与拆书中心）→ 导入自有/公版 TXT·MD（自动 UTF-8/GB18030 解码与中文章节切分）、标准 EPUB 或番茄/起点风向书单 CSV/JSON → 一键「AI 拆书」提炼黄金三章节奏图谱与文风 DNA 蓝图（严禁照搬原著人名与桥段）→ 在蓝图库在线精调指令并一键「应用到作品」，章内 AI 写作与后台批量流水线均会自动吸收该蓝图的节奏与文风约束。

---

## 五、Windows 注意事项

1. **PowerShell 执行策略拦截 `pnpm.ps1`**（报 `禁止运行脚本` / `UnauthorizedAccess`）时，任选其一：
   - 改用 `pnpm.cmd` 调用脚本：
     ```powershell
     pnpm.cmd env:init
     pnpm.cmd docker:up
     pnpm.cmd db:migrate
     pnpm.cmd dev
     ```
   - 或改用 **Git Bash** 执行 `pnpm <script>`；
   - 或以管理员身份执行一次性放行：`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。
2. **Docker Hub 拉取镜像很慢 / 超时**：先在 Docker Desktop → Settings → Docker Engine 配置镜像加速器（`registry-mirrors`）或设置 HTTP/HTTPS 代理，`Apply & Restart` 后重跑：
   ```bash
   pnpm docker:up
   ```
   若容器已部分创建，可先 `pnpm docker:down` 再启动。**首次启动会自动执行 `infra/init-db.sql` 启用 `vector` 扩展。**
3. 脚本均为跨平台 Node 实现（`scripts/*.mjs`），不依赖 `rm -rf` 等 POSIX 独占命令；终端建议使用 UTF-8 编码避免中文乱码。

---

## 六、常用命令

### 开发与验证

| 命令 | 说明 |
|---|---|
| `pnpm build` | 递归构建全部工作区（`shared`、`agents`、`server`、`worker`、`web`） |
| `pnpm typecheck` | 递归 TypeScript 类型检查（`web` 使用 `vue-tsc`） |
| `pnpm test` | 递归运行 Vitest 单元/集成测试 |
| `pnpm test:watch` | 监听模式运行测试 |
| `pnpm dev` | 并行启动各包开发进程（server / worker / web） |
| `pnpm clean` | 跨平台清理各包 `dist` 等构建产物 |

### Docker 与数据库

| 命令 | 说明 |
|---|---|
| `pnpm docker:up` | 启动 PostgreSQL(pgvector) 与 Redis |
| `pnpm docker:down` | 停止容器（保留数据卷） |
| `pnpm docker:reset` | **停止并删除数据卷**（清空数据库，慎用） |
| `pnpm docker:logs` | 跟踪容器日志 |
| `pnpm db:generate` | 依据 Drizzle Schema 生成迁移 SQL |
| `pnpm db:migrate` | 应用迁移到数据库（幂等） |

### 单包调试（示例）

```bash
pnpm --filter @fanxiaoshuo/server run dev
pnpm --filter @fanxiaoshuo/server run test
pnpm --filter @fanxiaoshuo/web run typecheck
```

---

## 七、主要 API（前缀 `/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 主动探测 PostgreSQL / Redis / Worker 心跳 |
| GET/POST/PATCH/DELETE | `/providers` | Provider 增删改查（Key 加密存储、响应脱敏） |
| GET/POST/PATCH/DELETE | `/models` | 模型目录与单价管理 |
| POST | `/models/:id/test` | 一键测通（经统一网关真实调用并落盘用量日志） |
| GET/PUT | `/agent-roles` | 4 个写书角色与默认模型绑定（PUT 批量更新绑定） |
| GET | `/usage-logs` | 用量日志分页筛选与汇总统计 |
| POST | `/runtime/smoke-jobs` | 入队 Mastra + BullMQ 冒烟任务 |
| GET | `/runtime/smoke-jobs/:jobId` | 查询冒烟任务状态 |
| GET | `/runtime/events` | SSE 实时事件流（Redis Pub/Sub 转发） |

### 书库 / 卷章 / 正文 / 快照 / 导出（Change 2）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/books` | 书架列表（`status` / `q` / `includeDeleted` 筛选）与新建作品 |
| GET/PATCH/DELETE | `/books/:bookId` | 作品详情、元信息更新、软删入回收站（`?permanent=true` 仅对回收站内作品生效） |
| POST | `/books/:bookId/restore` | 从回收站恢复作品 |
| GET | `/books/:bookId/tree` | 卷章目录树（分卷 + 章节顺序，驱动左侧大纲） |
| GET | `/books/:bookId/trash` | 作品回收站内的分卷 / 章节清单 |
| GET | `/books/:bookId/export` | 整本导出（`format=txt\|md\|fanqie\|qidian`，支持番茄与起点规范排版，返回文件流 + RFC 5987 `Content-Disposition`） |
| POST | `/books/:bookId/volumes` | 新建分卷 |
| PUT | `/books/:bookId/volumes/reorder` | 分卷排序 |
| PUT | `/books/:bookId/chapters/reorder` | 章节同卷排序与跨卷移动（单事务） |
| POST | `/books/:bookId/chapters` | 新建章节 |
| PATCH/DELETE | `/volumes/:volumeId` | 分卷重命名 / 软删 |
| POST | `/volumes/:volumeId/restore` | 恢复分卷 |
| GET/PATCH/DELETE | `/chapters/:chapterId` | 章节详情（含正文与 `version`）、元信息更新、软删 |
| POST | `/chapters/:chapterId/restore` | 恢复章节 |
| GET/PUT | `/chapters/:chapterId/content` | 读取 / 保存正文（携带 `expectedVersion` 做乐观并发校验，冲突返回 `409 CHAPTER_VERSION_CONFLICT`） |
| GET/POST | `/chapters/:chapterId/revisions` | 历史快照列表（倒序）与手动留底（返回快照详情，含正文） |
| GET | `/chapters/:chapterId/revisions/:revisionId` | 快照详情（回滚前预览） |
| POST | `/chapters/:chapterId/revisions/:revisionId/restore` | 安全回滚：先把当前正文自动留底为 `restore` 快照，再写入历史正文 |

### 设定记忆层（Book Bible）与章内流式 AI 写作（Change 3）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/PUT | `/books/:bookId/outline` | 读取 / 保存全书总大纲（主线、世界观概览、文风与禁忌、结局规划；新书默认返回空结构） |
| GET/POST | `/books/:bookId/cards` | 6 类设定卡列表（支持 `category` / `q` / `pinned` 筛选）与新建（含 pgvector 向量列预留） |
| GET/PATCH/DELETE | `/books/:bookId/cards/:cardId` | 单张设定卡详情、编辑 / 置顶切换、删除 |
| GET/PUT | `/chapters/:chapterId/summary` | 读取 / 手工保存本章细纲、剧情摘要、关键事件与出场人物 |
| POST | `/chapters/:chapterId/summary/extract` | 调用 `lorekeeper` 角色从正文提炼结构化摘要并落盘 `llm_usage_logs`（保留原有细纲） |
| POST | `/chapters/:chapterId/ai/context-preview` | 预览上下文组装结果（设定卡召回来源、前情摘要、Token 预算与裁剪状态、Prompt 预览） |
| POST | `/chapters/:chapterId/ai/stream` | 章内流式 AI 写作（`continue` / `expand` / `rewrite` / `polish`，POST+SSE 推送 `start`/`delta`/`done`/`error`，支持中止与用量审计） |
| POST | `/chapters/:chapterId/ai/apply` | 原子应用 AI 正文（单事务校验 `expectedVersion` → 先留底 `source: 'ai'` 不可变快照 → 更新正文与版本 +1） |

### 多 Agent 批量流水线与多流派模板 / HITL 门禁 / 深度四阶质检（Change 4, 7 & 8）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflows/templates` | 获取 5 套内置流派模板目录（`standard` / `deconstruct_imitate` / `blueprint_hitl` / `viral_deslop` / `deep_audit`） |
| GET | `/workflows/runs` | 分页筛选批量流水线列表（支持 `bookId` / `status` / `template` / `page` / `pageSize`） |
| POST | `/workflows/runs` | 创建批量流水线并入队（前置校验蓝图与角色绑定；`deconstruct_imitate` 缺蓝图返回 `409 REFERENCE_BLUEPRINT_REQUIRED`；支持 `chapterIds` 或 `autoCreateChapters` 互斥建章） |
| GET | `/workflows/runs/:runId` | 查询批次详情（含模板、批准状态、配置快照、累计 Token/费用、逐章有序步骤、结构化蓝图、去 AI 味前后对比报告、审稿得分与留底快照 ID） |
| PATCH | `/workflows/runs/:runId/steps/:stepId/blueprint` | 在线修改单章结构化蓝图（仅 `awaiting_approval` / `paused` 批次允许） |
| POST | `/workflows/runs/:runId/approve` | 批准全批章节蓝图并重新入队放行 Phase B 成文（支持可选上调 `maxCostUsd`；Phase B 跳过 `showrunner` 重规划） |
| POST | `/workflows/runs/:runId/pause` | 请求暂停（`queued` 立即转 `paused`；`running` 置位暂停标记在安全断点收敛为 `USER_PAUSED`） |
| POST | `/workflows/runs/:runId/resume` | 断点续跑（支持可选上调 `maxCostUsd`；预算耗尽未上调返回 `402 BUDGET_EXCEEDED`；跳过已完成章节重新入队） |
| POST | `/workflows/runs/:runId/cancel` | 取消批次（立即或安全断点收敛为 `cancelled`，含 `awaiting_approval` 立即取消，未执行步骤置 `skipped`，保留已完成章节） |
| POST | `/workflows/runs/:runId/steps/:stepId/retry` | 重试单个失败步骤并重新入队继续执行后续章节 |
| DELETE | `/workflows/runs/:runId` | 删除终态批次记录（`queued` / `running` / `paused` / `awaiting_approval` 活跃态拦截返回 `409 WORKFLOW_RUN_ACTIVE`，不删除已生成章节） |
| GET | `/workflows/events` | 批量流水线 SSE 实时事件流（支持 `?runId=` 过滤，推送 `ready` / `workflow-event`（含 `workflow.awaiting_approval` 与 `segmenting`/`refining`/`deslopping` 阶段）/ `ping`） |

### 创作工具盒（Change 5）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/toolbox/tools` | 获取 6 个内置 Schema 驱动工具的完整声明式目录（分类、字段 Schema、默认角色与可回写目标） |
| GET | `/toolbox/runs` | 分页筛选工具运行历史（支持 `toolId` / `bookId` / `status` / `page` / `pageSize`） |
| POST | `/toolbox/runs` | 同步执行创作工具（动态校验输入与角色绑定、可选注入作品 Book Bible 上下文、经统一网关调用落盘 `toolbox-run` 用量，上游异常脱敏留痕） |
| GET | `/toolbox/runs/:runId` | 查询单条工具运行完整详情（含归一化输入与结构化产出） |
| DELETE | `/toolbox/runs/:runId` | 删除历史记录（204，不影响已回写的设定卡与全书总大纲） |
| POST | `/toolbox/runs/:runId/apply-card` | 将指定结果条目一键存为目标作品的 Book Bible 设定卡（支持自定义分类、标题与置顶） |
| POST | `/toolbox/runs/:runId/apply-outline` | 将指定结果条目一键追加或替换写入目标作品全书总大纲的指定字段（保留其余 3 字段） |

### 合规参考书库与 AI 拆书蓝图（Change 6）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/library/books` | 参考书库分页筛选（`platform` / `genre` / `q` / `hasBlueprint`）与手工录入参考书 |
| POST | `/library/books/import-text` | 导入本地 TXT / Markdown（支持 UTF-8 / GB18030 自动解码与中文章节智能切分，最高 4MB） |
| POST | `/library/books/import-epub` | 零依赖解析标准 EPUB 文件（ZIP + OPF + XHTML 提取书名、作者与有序纯文本章节） |
| POST | `/library/books/import-catalog` | 批量导入番茄/起点等平台市场书单（支持 RFC 4180 CSV 或 JSON，单批最多 100 条） |
| GET/DELETE | `/library/books/:refBookId` | 参考书详情（样章目录 + 关联蓝图，不含正文）；删除参考书保留已生成的拆书蓝图（`referenceBookId` 置 null） |
| GET | `/library/books/:refBookId/chapters/:chapterId` | 按需懒加载单章参考正文 |
| POST | `/library/books/:refBookId/deconstruct` | 经统一网关触发 AI 拆书（默认前 3 章 + `showrunner`，落盘 `book-deconstruct` 用量）生成结构化蓝图 |
| GET | `/library/blueprints` | 拆书蓝图库分页筛选（`platformFlavor` / `referenceBookId` / `q`） |
| GET/PATCH/DELETE | `/library/blueprints/:blueprintId` | 蓝图详情、在线精调（标题/摘要/`promptDirective` 等）、删除（自动级联清理书籍绑定） |
| GET/PUT | `/books/:bookId/reference-blueprint` | 查询 / 绑定或解绑当前创作作品的参考风格蓝图（绑定后自动注入章内 AI 写作与 Worker 批量流水线） |

### pgvector 语义记忆与人物状态/伏笔账本（Change 8）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/books/:bookId/memory/status` | 查询作品向量索引覆盖率（设定卡/摘要已向量化数、活跃账本数与当前默认 Embedding 模型） |
| POST | `/books/:bookId/memory/reindex` | 经统一网关批量向量化设定卡与章节摘要写入 pgvector（无可用 Embedding 模型返回 `409 EMBEDDING_MODEL_NOT_CONFIGURED`） |
| POST | `/books/:bookId/memory/search` | 混合语义检索（向量余弦相似度 + 关键词），跨设定卡、章节摘要与账本条目返回排序结果 |
| GET/POST | `/books/:bookId/ledger` | 查询/筛选（`entryType` / `status` / `q`）与新增/幂等更新人物状态、伏笔线索或世界事件账本条目 |
| PATCH/DELETE | `/books/:bookId/ledger/:entryId` | 编辑或删除单条账本条目 |
| POST | `/chapters/:chapterId/ledger/reconcile` | 调用 `lorekeeper` 从本章正文校准人物状态与伏笔进度（幂等 upsert 并落盘 `memory-reconcile` 用量） |

---

## 八、协作与红线

- **契约先行**：跨包数据结构先在 `packages/shared` 定义 Zod Schema，禁止用 `any` 或绕过类型约束。
- **密钥安全**：API Key 仅存数据库加密字段，日志与错误响应必须脱敏；严禁硬编码密钥。
- **统一入口**：所有 LLM 调用必须经 `packages/agents` 的 `ModelGateway`，保证计量、成本估算与错误追踪可审计。
- **Clean-Room**：代码、UI 样式、Prompt 与文案全部原创。
- 详细协作规范见 [`AGENTS.md`](./AGENTS.md)，进行中变更见 [`openspec/changes/`](./openspec/changes)。
