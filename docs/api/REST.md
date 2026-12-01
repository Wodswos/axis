# Axis REST API 语义与契约规范

本文明确定义 Axis 面向外部 Agent、受管执行与绑定 Agent 的 REST API 语义、请求/响应契约、错误码与并发控制规则。

> **版本标注说明**：
> - 未加标记的内容为 **v1.1 当前已实现并生效的语义**（对应 `apps/server/src` 现有代码）；
> - 标注 **`[v1.2 目标]`** 的内容为针对当前实现痛点设计的重构目标契约，供后续后端升级与测试对齐使用，文末附完整改造清单。

配套文档：[ROUTINE.md](./ROUTINE.md)（工作流与业务约定）｜[SKILL.md](./SKILL.md)（面向 Codex 等 Agent 的精简实操手册）。

---

## 一、接入、认证与请求约束

### 1. 基础入口

| 入口 | 认证 | 说明 |
| --- | --- | --- |
| `/api/v1/*` | `Bearer ctx_<64位hex>` | 外部 Agent 业务 API 与受管执行子集 |
| `/api/agent-context/{agentId}/*` | `Bearer nxa_<64位hex>` | Axis 启动的绑定 Agent 专用回调 API |
| `/api/openapi.json` | 公开匿名 | 机器可读 OpenAPI 3.0 契约（同源核对字段） |
| `/api/docs` | 公开匿名 | 内置 Swagger UI |
| `/api/guide.md` / `/api/skill.md` | 公开匿名 | 公开 Agent 技能入口（在线阅读 / 下载） |

### 2. Token 权限等级

在网页「设置 → Agent API」创建，每账号最多 50 个，有效期 1–365 天，服务端仅存 SHA-256 摘要：

- **`read`**：仅允许业务 `GET`。
- **`write`**：允许业务 `GET / POST / PATCH / PUT / DELETE`（任务、项目、正文版本、关闭交付、习惯、复盘）。
- **`execute`**：在 `write` 基础上，额外允许访问受管执行白名单（见第六节）。**不包含**原始终端、工具权限审批、停止/删除环境、SSH/K8s/模型凭据管理或账号管理。
- **`nxa_`（绑定凭据）**：由 Axis 启动 Agent 时注入（环境变量 `NEXUS_AGENT_TOKEN` 或文件 `NEXUS_AGENT_TOKEN_FILE`），仅限访问该 Agent 自身的 `/api/agent-context/{agentId}/*`，不能调用 `/api/v1/*`。

### 3. 通用请求头与限流

| 请求头 | 适用场景 | 语义 |
| --- | --- | --- |
| `Authorization` | 全部受保护接口 | `Bearer <token>` |
| `Content-Type` | 所有带 JSON 请求体的写入 | 必须为 `application/json`（否则 `415`） |
| `Idempotency-Key` | `/api/v1` 常规业务写入 | 1–128 位 `[A-Za-z0-9_.:-]`；同账号 24h 内（最多 1000 条）同方法+路径+请求体直接重放原响应并带 `Idempotency-Replayed: true`；请求体不同返回 `409` |
| `If-Match` | 单对象更新/删除/恢复/关闭 | 传入 `GET` 返回的 `ETag`；不一致返回 `412`。`POST /tasks/{id}/close` **必填**且禁止 `*` |
| `X-Cortex-User` | 可选防串号校验 | 与 Token 所属账号不符时返回 `409` |

**请求体大小与限流：**
- **常规业务 `/api/v1/*`**：240 次/分钟/账号；请求体上限 **64 KiB**。
- **正文版本 `*/description`、`*/revisions*`**：180 次/分钟/账号；`/description` 请求体上限 **512 KiB**（正文最多 100,000 字符）。
- **`POST /api/v1/tasks/{id}/close` 与 `POST /api/v1/tasks`**：`[v1.2 目标]` 请求体上限统一放宽至 **512 KiB**（当前 v1.1 的 HTTP 中间件仅对 `/description` 放宽，导致 `/close` 超过 64 KiB 时提前返回 `413`，与 95,000 字符校验冲突）。
- **受管执行 `/api/v1` 白名单**：120 次/分钟/账号（注意 v1.1 中 `workspace-launch` 内部另有一层 60 次/分钟限流，`[v1.2 目标]` 统一在响应头与文档中对齐）。
- **绑定 Agent 回调**：240 次/分钟/Agent。

---

## 二、通用响应与变更回执（`change`）语义

### 1. 基础响应结构

- **单对象**：`{ "data": { ... } }`，单对象 `GET` 附带响应头 `ETag`。
- **分页列表**：`{ "data": [...], "total": 120, "offset": 0, "limit": 100 }`（`limit` 默认 100，最大 500）。
- **错误响应**：`{ "error": "人类可读的明确错误原因" }`。

### 2. 变更回执（`change`）统一语义

所有成功的写操作都在 `{ "data": ... }` 同级返回 `"change"`，让 Agent 无需二次查询即可向用户汇报准确变更。

#### v1.1 当前现状（存在 4 套不统一结构，调用方暂需兼容）
1. **常规业务 CRUD / `/close`**：`{ operation, outcome: "applied", changedCount, changes: [{ resource, id, action, url, path, fields }] }`
   - 已知缺陷：软删除时 `action` 返回 `"updated"` 而非 `"deleted"`；`path` 包含每层完整 10 字段对象，级联删除时较冗余；超过 240 字符的字段折叠为 `{ characters, sha256 }`。
2. **正文/版本接口**：`{ operation, outcome: "applied", taskId, url, beforeRevisionId, afterRevisionId, title: { before, after }, notes: { before, after } }`。
3. **受管执行写入**：`{ operation, outcome: "accepted" | "preview", resources: [{ resource, id, taskId, environmentId, state, name, directory, branch, requestId }] }`（`preview` 当前 `resources` 为空数组）。
4. **绑定 Agent 回调**：`{ operation, outcome: "applied", agentId, taskId, documentId?, documentUrl?, taskCompleted? }`。

#### `[v1.2 目标]` 统一 `change` 信封契约
所有写接口收敛为同一顶层结构：

```json
{
  "data": { "...": "..." },
  "change": {
    "operation": "PATCH /api/v1/tasks/t_123",
    "outcome": "applied",
    "summary": "已更新「Axis / API / 重构回执」：priority 4 -> 7",
    "changedCount": 1,
    "items": [
      {
        "resource": "task",
        "id": "t_123",
        "title": "重构回执",
        "pathText": "Axis / API / 重构回执",
        "url": "/tasks?focusTask=t_123",
        "action": "updated",
        "fields": {
          "priority": { "before": 4, "after": 7 }
        }
      }
    ]
  }
}
```

- `outcome` 枚举：`applied`（已同步落盘）/ `accepted`（异步已受理，须轮询）/ `noop`（无实际变化，`changedCount: 0`）/ `preview`（只读预览）。
- `action` 枚举：`created` / `updated` / `soft_deleted` / `restored` / `closed` / `accepted` / `delivered`（彻底修复软删除误报 `updated`）。
- 长文本（> 240 字符）仍折叠为 `{ characters, sha256 }`；`pathText` 用紧凑路径字符串替代完整祖先对象数组；后端按受影响 ID 定向计算 diff，避免全库扫描。

---

## 三、工作空间上下文与任务定位接口

### 1. `GET /api/v1/context` — 快速掌握全局工作空间

- **权限**：`read` / `write` / `execute`
- **当前 v1.1 参数**：`limit`（默认 100，最大 500）、`offset`（默认 0）
- **当前 v1.1 返回**：`account`（`userId`、`permission`）、`generatedAt`、`counts`（`tasks` / `active` / `projects`）、`roots`（分页顶层活动节点 `TaskSummary`，不含 `notes`）、`policies`、`next`。
- **`[v1.2 目标]` 增强参数与返回**：
  - 支持 `depth=1|2`（默认 `2`，返回顶层项目及一级子节点摘要，避免 N+1 探测）；
  - 每个 `TaskSummary` 增加 `childCount`、`activeChildCount`、`hasChildren`；
  - `counts` 细分 `inbox` / `todo` / `doing` / `overdue` / `dueSoon`；
  - 附加 `doing`（进行中 Top 20）、`upcoming`（近期到期 Top 20，需传可选 `timeZone`）；当使用 `execute` Token 时附加 `activeAgents` 与 `workspaceProfiles` 摘要。

### 2. `GET /api/v1/tasks/{id}/context` — 单节点定位与下钻

- **权限**：`read` / `write` / `execute`（同时支持 Project ID、Node ID、TODO ID）
- **参数**：`limit`、`offset`（控制 `children` 分页）
- **返回**：
  - `task`：目标完整对象（含完整 `notes`）
  - `path`：从根到当前节点的有序路径数组
  - `children`：分页直接子节点摘要（`[v1.2 目标]` 每项补充 `childCount` / `hasChildren`）
  - `resources`：挂在该节点下的结构化链接资源
  - `workspace`：继承后的有效绑定信息（`disabled`、`workspaceId`、`workspaceSource`、`environmentId`、`environmentSource`）
  - `url`：相对页面路径 `/tasks?focusTask=<id>`
  - `[v1.2 目标]`：`activeAgents` 摘要、`deliveryDocuments`（已关联的交付文档摘要）。

### 3. `GET /api/v1/tasks` 与 `GET /api/v1/projects` — 列表与搜索

| 查询参数 | 适用接口 | 说明 |
| --- | --- | --- |
| `q` | `/tasks`, `/projects` | 标题与正文关键词不区分大小写搜索 |
| `status` | `/tasks`, `/projects` | `inbox` / `todo` / `doing` / `done` / `archived`（项目仅 `todo` / `archived`） |
| `parentId` | `/tasks` | 仅直接子节点；传空字符串 `parentId=` 查顶层 |
| `projectId` | `/tasks` | 指定项目 ID 下的全部后代任务 |
| `includeDeleted` | `/tasks`, `/projects` | `true` / `false`（默认 `false`） |
| `limit` / `offset` | 全部列表 | 分页参数，默认 100，最大 500 |
| `summary` `[v1.2 目标]` | `/tasks`, `/projects` | `true` 时返回轻量化摘要，不返回长正文 `notes` |
| `includePath` `[v1.2 目标]` | `/tasks` | `true` 时附加 `pathTitles` 便于同名候选直接消歧 |
| `kind` `[v1.2 目标]` | `/tasks` | `todo` / `node` 筛选 |
| `priority` `[v1.2 目标]` | `/tasks` | 1–10 的整数（10 最高）（支持逗号分隔多选） |
| `dueBefore` / `dueAfter` `[v1.2 目标]` | `/tasks` | 按截止时间范围过滤（兼容 ISO-8601 与 UTC 毫秒） |

---

## 四、项目、任务与正文版本接口

### 1. 创建与修改规则

| 操作 | 端点 | 关键语义 |
| --- | --- | --- |
| 创建项目 | `POST /api/v1/projects` | 必填 `title`；可选 `notes`、`status`（`todo`/`archived`）、`order`、样式字段。创建后 `project: true, kind: "node", parentId: null` |
| 创建 TODO | `POST /api/v1/tasks` | `kind` 为 `"todo"` 或省略时：**强制必填** `title`、`parentId`（顶层显式 `null`）、`priority`（1–10 的整数（10 最高））、`dueAt`；禁止初始状态为 `done`/`archived`；`startAt` 可选且 `startAt <= dueAt`；状态省略时有父节点默认 `todo`，顶层默认 `inbox` |
| 创建文档/分组 | `POST /api/v1/tasks` | `kind: "node"`，豁免 `priority` 与 `dueAt`，默认状态 `todo`；`[v1.2 目标]` 同样要求显式传 `parentId`（顶层传 `null`） |
| 读取单对象 | `GET /api/v1/{tasks\|projects}/{id}` | 返回完整对象与 `ETag` |
| 局部修改 | `PATCH /api/v1/{tasks\|projects}/{id}` | 仅传变化字段，建议带 `If-Match`；**禁止**直接把 TODO 改为 `done`/`archived`（返回 `409`）；`node` 转 `todo` 时强制补齐 `priority` 和 `dueAt`；禁止写入 `id`/`ownerId`/`createdAt`/`updatedAt`/`completedAt`（未知字段返回 `400`） |
| 软删除 | `DELETE /api/v1/{tasks\|projects}/{id}` | 级联软删除整棵后代子树，可恢复 |
| 恢复 | `POST /api/v1/{tasks\|projects}/{id}/restore` | 按回收站规则恢复原对象及必要层级 |

> **时间格式语义**：
> - **v1.1 现状**：`dueAt` / `startAt` 仅接受 **UTC epoch 毫秒整数**（范围 `100000000000`–`8640000000000000`），传秒级时间戳或字符串返回 `400`。
> - **`[v1.2 目标]`**：写入同时兼容 **带明确时区偏移或 `Z` 的 ISO-8601 字符串**（如 `"2026-12-03T18:00:00+08:00"`）与 UTC 毫秒，内部仍存 UTC 毫秒；无时区偏移的字符串仍返回 `400`。

### 2. 正文与版本控制（CAS）

适用于 `/api/v1/tasks/{id}` 与 `/api/v1/projects/{id}`：

| 操作 | 端点 | 请求体 / 语义 |
| --- | --- | --- |
| 读取最新正文与版本 | `GET /{id}/description` | 返回 `{ id: revisionId, taskId, title, notes, createdAt, source, ... }` |
| CAS 更新正文 | `PATCH /{id}/description` | `{ "expectedRevisionId": "...", "notes": "完整合并后正文" }`；版本过期返回 `409`，不覆盖他人修改 |
| 版本历史列表 | `GET /{id}/revisions?offset=0` | 每页 50 条，不含正文全文，返回 `{ revisions, total, currentRevisionId }` |
| 读取指定版本全文 | `GET /{id}/revisions/{revisionId}` | 返回该版本完整 `title` 与 `notes` |
| 恢复历史版本 | `POST /{id}/revisions/{revisionId}/restore` | `{ "expectedRevisionId": "..." }`；生成新版本，不删除后续历史 |

> **注意**：正文版本接口使用 `expectedRevisionId` 做 CAS，不使用 `If-Match` 与 `Idempotency-Key` 重放；网络超时后应先 `GET /description` 核对是否已生效。

---

## 五、任务收尾与交付文档接口

### `POST /api/v1/tasks/{id}/close`

- **权限**：`write` / `execute`
- **必填请求头**：`If-Match: <GET /tasks/{id} 返回的准确 ETag>`（禁止 `*`）；强烈建议携带 `Idempotency-Key`。
- **请求体（v1.1）**：
  ```json
  {
    "status": "done",
    "summary": "一句话交付摘要（1–2000 字符）",
    "document": {
      "title": "交付文档标题（1–2000 字符）",
      "notes": "## 结果与结论\n...\n## 关键决策\n...\n## 验证与证据\n...\n## 产物链接\n...\n## 遗留与接续事项\n..."
    }
  }
  ```
- **`[v1.2 目标]` 支持复用已有交付文档**：
  - 允许传入 `"documentId": "<已有子文档或关联文档ID>"` 替代 `document`（两者二选一），用于绑定 Agent 已通过 `/reports` 生成交付文档、或用户已提前写好文档的场景，避免重复生成第二篇文档；
  - 除在 `task.notes` 回填 Markdown 摘要与链接外，同时在结构化 `links` 中写入关联关系。
- **原子事务语义**：
  1. 校验目标必须是未结束的 TODO（`node` 返回 `400`，已 `done`/`archived` 返回 `409`）；
  2. 在同一暂存事务中：创建/关联子文档节点（带来源工单回链）+ 在 TODO 正文追加摘要与文档链接 + 将 TODO 设为 `done` 或 `archived`；
  3. 任一步超长（文档或工单正文超 100,000 字符）或校验失败时整笔回滚，绝不残留半成品；
  4. 相同 `Idempotency-Key` 成功重放时直接返回原 `{ data: { task, document }, change }`，不会重复建文档。

---

## 六、受管 Workspace / Agent 执行接口（需 `execute` Token）

所有受管执行端点均挂载在 `/api/v1/*` 下，要求 `execute` 权限，拒绝 `read`/`write`（`403`）和 `nxa_`（`401`）。

### 1. 端点清单

| 分组 | 方法与路径 | 说明 |
| --- | --- | --- |
| 模板发现 | `GET /api/v1/workspace-profiles` | 列出当前账号可用 Workspace 模板（`workspaceId`） |
| 模板详情 | `GET /api/v1/workspace-profiles/{id}` | 读取单个模板的完整 `config` |
| 任务配置 | `GET /api/v1/workspaces/{taskId}` | 读取任务继承的有效配置、来源路径、匹配环境与近期指令 |
| 路径预览 | `POST /api/v1/workspaces/{taskId}/preview` | 只读预览 `workRoot` / `directory` / `branch`（传 `worktreeName` + 现有 `environmentId` 或新 `config`+`requestId`） |
| 实例状态 | `GET /api/v1/workspace-environments/{id}` | 轮询实例状态（`queued`/`preparing`/`ready`/`failed`/`paused`/`stopped`）与实际目录/分支 |
| 组合启动 | `POST /api/v1/tasks/{taskId}/workspace-launch` | 持久化意图并异步创建新实例（可选同时创建 Agent） |
| 产品预设 | `GET /api/v1/agent-products` | 列出内置 Agent 产品（`codex-native` 等）及对应 `mode`/`command` |
| Provider | `GET /api/v1/agent-providers` | 列出当前账号已配置的 Provider（不含模型凭据） |
| Prompt 草稿 | `GET /api/v1/tasks/{taskId}/agent-prompt` | 读取任务默认 Prompt 草稿 |
| 任务 Agent | `GET /api/v1/tasks/{taskId}/agents` | 列出绑定到该任务的已有 Agent 会话 |
| 添加 Agent | `POST /api/v1/tasks/{taskId}/agents` | 在已有实例上新增 Agent 会话 |
| Agent 详情 | `GET /api/v1/agents/{id}` | 查询 Agent `state`、`stage`、`directory`、`branch`、`currentRound`、`error` |
| 增量事件 | `GET /api/v1/agents/{id}/events?after=0` | 按游标拉取事件（每页 200 条，返回 `nextCursor`/`hasMore`） |
| 对话快照 | `GET /api/v1/agents/{id}/conversation` | 读取结构化可读对话、近期 `runs` 与 `messages` |
| 发送消息 | `POST /api/v1/agents/{id}/messages` | `{ "requestId": "...", "text": "..." }`，按 `requestId` 幂等 |
| 基础设施发现 `[v1.2 目标]` | `GET /api/v1/servers`、`GET /api/v1/workspace-environments` | 只读脱敏列表（仅 id/name/host/state，不含密码与凭据），便于 Agent 无模板时发现主机或跨任务复用实例 |

### 2. 创建与幂等语义

- **幂等机制**：受管写入使用请求体中的 `requestId`（1–128 位 `[A-Za-z0-9_-]`），服务端持久化保存意图；网络中断或服务重启后，以**原 `requestId` + 原请求体**重试会继续未完成步骤，不会重复建环境或 Agent；若同 `requestId` 改了内容返回 `409`。
- **`workspace-launch` 配置解析**：
  - **v1.1 现状**：即使传入 `workspaceId`，请求体仍**必须**提供完整 `config`（包含全部 11 个必填字段）；`agent` 必须显式提供 `name`、`mode`、`command`。
  - **`[v1.2 目标]`**：`config` 变为可选，服务端按 **`显式 config 覆盖 > workspaceId 模板 > 任务继承有效配置`** 自动补全；`agent` 传入 `productId` 或 `providerId` 时自动推导 `mode` 与 `command`（`claude` 模式不再要求传占位 `command`）。
- **目录与 Worktree 互斥**：`worktree: true`、`isolatedDirectory: true` 与非空自定义 `directory` 三者互斥；`worktreeName` 须匹配 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$` 且在同一实例内唯一（重名返回 `409`）。
- **异步状态机**：创建成功响应表示**意图已持久化受理**（`change.outcome: "accepted"`），并非环境已就绪或任务已完成；必须轮询 `GET /api/v1/workspace-environments/{id}` 与 `GET /api/v1/agents/{id}` 确认真实状态。

---

## 七、绑定 Agent 回调接口（需 `nxa_` 凭据）

由 Axis 启动的 Agent 从环境读取 `NEXUS_TASK_CONTEXT_URL` 和凭据（优先每次读取 `NEXUS_AGENT_TOKEN_FILE`，无文件时读 `NEXUS_AGENT_TOKEN`）：

| 操作 | 方法与路径 | 说明 |
| --- | --- | --- |
| 读取完整上下文 | `GET /api/agent-context/{id}?taskId=...` | 返回绑定 `task`、`revision`、`hierarchy`、`ancestors`/`children`/`resources`、`currentRound`、未确认 `messages`、待答 `questions` 及全部回调 URL |
| 刷新层级路径 | `GET /api/agent-context/{id}/hierarchy` | 仅获取根到当前 Task 的最新路径与直接子节点 |
| 未确认消息 | `GET /api/agent-context/{id}/messages` | 拉取当前轮次未确认的用户消息 |
| 确认消息 | `POST /api/agent-context/{id}/messages/ack` | `{ "messageIds": [...] }`（每次最多 100 条） |
| 上报进展/提问 | `POST /api/agent-context/{id}/events` | `{ "requestId", "kind": "assistant\|thought\|waiting\|running\|idle", "text", "questions?", "suggestions?" }`（`questions` 仅 `waiting` 可用） |
| 提交本轮报告 | `POST /api/agent-context/{id}/reports` | `{ "requestId", "roundId", "summary", "verification?", "remaining?", "artifacts?", "suggestions?", "writeBack?" }`；原子创建本轮交付文档子节点并回填摘要/链接到 TODO，进入 `awaiting_review`，**不自动完成 Task**（返回 `documentId`、`documentUrl`、`taskCompleted: false`）；有未处理队列消息时返回 `409` |
| 更新绑定正文 | `PATCH /api/agent-context/{id}/description` | `{ "expectedRevisionId", "notes" }`，遵循 CAS 版本冲突检查 |

---

## 八、习惯与复盘接口

| 资源 | 端点 | 关键规则 |
| --- | --- | --- |
| 习惯 CRUD | `GET/POST /api/v1/habits`、`GET/PATCH/DELETE /api/v1/habits/{id}`、`POST /api/v1/habits/{id}/restore` | 名称字段 `name`；`cadence` 支持 `daily`/`weekly`/`interval`/`custom`；多提醒用 `reminderTimes: ["08:00","20:00"]`（与旧 `reminderAt` 互斥）；删除保留打卡记录 |
| 习惯打卡 | `GET/POST /api/v1/habits/{id}/check-ins` | `POST` 传 `{ "date": "YYYY-MM-DD", "delta": 1 }`（调用方本地日期，负数为撤销，单次绝对值 ≤ `min(targetPerDay * 3, 10000)`） |
| 复盘草稿 | `GET /api/v1/reviews?kind=daily\|weekly`、`GET/PUT/PATCH/DELETE /api/v1/reviews/{id}` | ID 为 `daily_YYYY-MM-DD` 或 `weekly_YYYY-MM-DD`（周期首日）；字段 `highlights`/`plan`/`friction`/`resolution`/`nextSteps`；修改已完成复盘会恢复为草稿；**DELETE 永久删除无回收站** |
| 完成复盘 | `POST /api/v1/reviews/{id}/complete` | 必填 `{ "timeZone": "Asia/Shanghai" }`（IANA 时区），生成任务与专注汇总快照 `facts` |

---

## 九、状态码、冲突与重试规范

| HTTP 状态码 | 含义 | Agent 处理原则 |
| --- | --- | --- |
| `400` | 参数/字段/格式无效（如未知字段、TODO 缺 `priority`/`dueAt`） | 对照错误信息与 OpenAPI 修正参数，不得原样重试 |
| `401` | Token 缺失、无效、过期或已撤销 | 停止认证请求；绑定 Agent 重读凭据文件后按原 `requestId` 重试 1 次，仍失败则提示恢复会话 |
| `403` | 权限不足（如 `read` 写入、`write` 调受管执行）或 Origin 受限 | 立即停止该操作，向用户说明所需权限等级 |
| `404` | 资源不存在、已软删除或不属于当前账号 | 核对 ID、资源类型和 `includeDeleted`，不猜测跨账号归属 |
| `409` | 业务冲突（直接 PATCH `done`/`archived`、幂等键复用不同请求体、正文版本过期、worktree 重名、有未读消息） | 先区分原因：正文冲突须重读合并；幂等/状态冲突须核对现状，**禁止靠换 key 绕过** |
| `412` | `If-Match` 与最新 `ETag` 不一致 | 重新 `GET` 对比并发改动并合并，不得无脑换新 ETag 覆盖他人内容 |
| `413` | 请求体超过大小限制 | 精简正文或改走 `/description`；不得塞入大附件 |
| `415` | 缺少 `Content-Type: application/json` | 补齐请求头 |
| `429` | 触发限流或并发队列上限 | 按 `Retry-After` 等待（默认约 60 秒）后重试 |
| `5xx` / 网络超时 | 临时服务或网络故障 | `GET` 最多重试 2 次；带 `Idempotency-Key` 或 `requestId` 的写入复用**原方法+路径+键+请求体**重试最多 2 次；无幂等回放的 CAS 正文接口须先 `GET` 核对结果 |

---

## 附录：v1.1 → v1.2 后端重构清单（Gap Checklist）

以下 8 项为结合当前代码（`apps/server/src`）梳理出的明确改造点：

1. **P0 · 修复 `bodyLimit` 冲突**（`apps/server/src/index.ts`）：将 `POST /api/v1/tasks/{id}/close` 与 `POST /api/v1/tasks` 的请求体上限从 64 KiB 放宽至 512 KiB，与 95,000/100,000 字符校验一致。
2. **P0 · 简化 `workspace-launch` 与 `agents` 入参**（`workspaces/launch.ts`、`agents/service.ts`）：`workspace-launch` 支持省略 `config` 自动从 `workspaceId` 或任务继承配置解析；`agent` 支持由 `productId`/`providerId` 自动推导 `mode`/`command`；`claude` 模式不再要求传占位 `command`。
3. **P0 · 清理 OpenAPI 受管接口矛盾描述**（`restSchema.ts`）：生成 `/api/v1/*` 受管 OpenAPI 时替换掉原 `browserSession` 描述与 401 文案。
4. **P1 · 增强 `GET /api/v1/context` 与 `GET /api/v1/tasks`**（`rest.ts`、`taskWorkflow.ts`）：`/context` 增加 `depth=2`、`childCount`、`statusCounts`、`doing`/`upcoming`；`/tasks` 增加 `summary=true`、`includePath=true`、`kind`、`priority`、`dueBefore`/`dueAfter`。
5. **P1 · 统一 `change` 回执与修复软删除**（`taskWorkflow.ts`、`executionApi.ts`、`taskDescriptions.ts`、`agents/routes.ts`）：收敛 4 套回执格式，修复软删除误报 `updated`，精简 `pathText`，新增 `summary`，修复 `preview` 空 `resources`，避免全库 diff。
6. **P1 · 时间字段兼容 ISO-8601**（`rest.ts`）：`dueAt` / `startAt` 同时接受带时区 ISO-8601 字符串与 UTC 毫秒。
7. **P1 · `/close` 支持关联已有文档 & 结构化链接**（`rest.ts`、`taskWorkflow.ts`）：支持 `documentId` 复用已有文档，并同步写入结构化 `links` 关联；`kind: "node"` 创建同样要求显式 `parentId`。
8. **P2 · 构建与文档路径迁移**（`rest.ts`、`copy-agent-guide.mjs`、`Dockerfile`、`.dockerignore`、单测/E2E）：将公开入口切换至 `docs/api/`（`/api/guide.md`、`/api/skill.md`、`/api/docs/routine.md`、`/api/docs/rest.md`），并移除旧 `docs/skills/axis-api/`。
