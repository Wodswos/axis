---
name: axis-api
description: 通过 Axis REST API 快速掌握工作空间、在正确位置创建与管理任务、启动受管 Workspace/Agent 执行任务、生成交付文档并输出简洁变更回执。用于管理 Axis 工作数据或执行绑定 Task；纯本地代码仓库操作不触发此技能。
---

# Axis API Skill

面向 Codex 等 Agent 的直接可执行手册。完整协作规范见 [ROUTINE.md](./ROUTINE.md)，完整接口契约与错误码见 [REST.md](./REST.md)。

---

## 0. 连接与凭据（先核对，再调用）

1. **确定服务来源（`AXIS_URL`）**：
   - 优先使用用户本轮提供的指南/实例 URL 的来源（协议+主机+端口）；
   - 其次读取环境变量 `AXIS_URL`（兼容旧配置 `NEXUS_URL` / `CORTEX_URL`）；
   - 都没有时**先向用户询问实例地址**，不猜测第三方地址，不向非同源域名转发 Token。
2. **读取凭据**：
   - **普通业务 / 受管执行**：读取环境变量 `AXIS_TOKEN`（兼容旧配置 `NEXUS_TOKEN` / `CORTEX_TOKEN`，格式 `ctx_...`）。缺失时引导用户在 Axis「设置 → Agent API」创建对应权限（`read` / `write` / `execute`）的 Token；**绝不索要浏览器 Cookie，绝不在对话、URL、代码或文档中输出 Token**。
   - **绑定执行 Agent**：若环境存在 `NEXUS_TASK_CONTEXT_URL` 与 `NEXUS_AGENT_TOKEN_FILE`（或 `NEXUS_AGENT_TOKEN`，格式 `nxa_...`），直接走第 4 节「绑定 Agent 模式」，不需要全账号 Token。
3. **在线字段核验**：随时可匿名读取 `$AXIS_URL/api/openapi.json` 核对当前实例已生效的精确字段。所有 JSON 写入必须带 `-H 'Content-Type: application/json'`。

---

## 1. 模式路由

| 你要做什么 | 所需权限 | 直接跳转 |
| --- | --- | --- |
| 快速摸底工作空间、查项目与任务 | `read`+ | 场景 A |
| 在正确位置创建 TODO / 文档 / 项目 | `write`+ | 场景 B |
| 更新任务字段或合并正文 | `write`+ | 场景 C |
| 创建 Axis 管理的 Workspace / Agent 执行任务 | `execute` | 场景 D |
| 结束 / 完成 TODO 并生成交付文档回填 | `write`+ | 场景 E |
| 在已被 Axis 启动的绑定会话中回报进展/交付 | `nxa_` | 第 4 节 |

---

## 2. 五大核心场景实操配方

### 场景 A：快速掌握 Workspace

```bash
# 1. 拉取全局概览（计数 + 活动根项目/顶层任务，不含超长正文）
curl -s "$AXIS_URL/api/v1/context?limit=100" \
  -H "Authorization: Bearer $AXIS_TOKEN"

# 2. 按需下钻目标项目或任务（返回完整正文、根到目标 path、直接子节点、资源与 Workspace 继承）
curl -s "$AXIS_URL/api/v1/tasks/$TARGET_ID/context?limit=100" \
  -H "Authorization: Bearer $AXIS_TOKEN"

# 3. 仅知道名称时按关键词搜索（支持 q、status、projectId、parentId）
curl -s "$AXIS_URL/api/v1/tasks?q=关键词&status=doing&limit=100" \
  -H "Authorization: Bearer $AXIS_TOKEN"
```

**执行要点**：
- `total > 当前页条数` 时按 `offset` 翻页，不能把第一页当全部。
- 摸底后向用户输出简短态势：活跃项目/路径、进行中与近期到期项、未展开的分支范围。

---

### 场景 B：在正确位置创建 Task（强制排期与优先级）

**创建前检查清单**：
1. **确认父位置 `parentId`**：优先用用户给的 ID/链接 → 按名称搜并核对完整 `path` 消歧 → 若有同名歧义，列出候选路径请用户选定，**禁止盲建同名根节点**。
2. **检查重复**：先看目标父节点下是否已有同主题活跃任务，能复用不重复建。
3. **补齐 TODO 必填项**：新建 TODO 必须有明确的 `parentId`（顶层显式传 `null`）、`priority`（`P0` 高 / `P1` 重要 / `P2` 紧急 / `P3` 普通）、`dueAt`（当前接口要求 **UTC epoch 毫秒整数**，`startAt` 可选且 `<= dueAt`）。
   - **缺时间、时区或优先级时必须先问用户**（除非用户已给过明确通用约定），严禁默填 `P3` 或“今天”。
   - 文本/分组节点（`kind: "node"`）与项目（`POST /api/v1/projects`）不套用 TODO 排期，但不得把待办伪装成 `node`。

```bash
# 创建 TODO（示例：Asia/Shanghai 2026-12-03 18:00 = 1796292000000）
curl -s -X POST "$AXIS_URL/api/v1/tasks" \
  -H "Authorization: Bearer $AXIS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: create-task-unique-001" \
  -d '{
    "title": "重构变更回执格式",
    "kind": "todo",
    "parentId": "已核实的父节点ID",
    "status": "todo",
    "priority": "P1",
    "dueAt": 1796292000000,
    "notes": "## 目标\n...\n## 验收条件\n..."
  }'
```

---

### 场景 C：安全修改任务与正文（防并发覆盖）

```bash
# 1. 先 GET 单对象，取响应头 ETag
curl -i -s "$AXIS_URL/api/v1/tasks/$TASK_ID" \
  -H "Authorization: Bearer $AXIS_TOKEN"

# 2. 局部 PATCH（只传变化字段 + If-Match + Idempotency-Key）
curl -s -X PATCH "$AXIS_URL/api/v1/tasks/$TASK_ID" \
  -H "Authorization: Bearer $AXIS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: \"$ETAG\"" \
  -H "Idempotency-Key: patch-task-unique-001" \
  -d '{"priority": "P0", "dueAt": 1796378400000}'
```

- **改长正文或合并设计文档**：优先走版本 CAS 接口 `GET /api/v1/tasks/$TASK_ID/description` 取 `id`（即 `expectedRevisionId`），再 `PATCH /api/v1/tasks/$TASK_ID/description` 传 `{"expectedRevisionId":"...","notes":"合并后的完整正文"}`。遇 `409` 必须重读合并，禁止直接换版本号硬覆盖。
- **禁止**通过 `PATCH` 把 TODO 状态改成 `done` 或 `archived`（会返回 `409`），结束任务必须走场景 E。

---

### 场景 D：创建受管 Workspace / Agent 执行 Task（必须 `execute` Token）

**切记区分 4 个对象**：`taskId`（业务工单）、`workspaceId`（模板）、`environmentId`（运行实例）、`agentId`（执行会话）。

#### 第 1 步：发现配置与已有会话（复用优先）
```bash
# 查看任务继承的 Workspace 配置与可复用环境
curl -s "$AXIS_URL/api/v1/workspaces/$TASK_ID" -H "Authorization: Bearer $AXIS_TOKEN"
# 查看账号已有模板、任务下已有 Agent、可用产品预设与 Provider
curl -s "$AXIS_URL/api/v1/workspace-profiles" -H "Authorization: Bearer $AXIS_TOKEN"
curl -s "$AXIS_URL/api/v1/tasks/$TASK_ID/agents" -H "Authorization: Bearer $AXIS_TOKEN"
curl -s "$AXIS_URL/api/v1/agent-products" -H "Authorization: Bearer $AXIS_TOKEN"
curl -s "$AXIS_URL/api/v1/agent-providers" -H "Authorization: Bearer $AXIS_TOKEN"
```
- 若分支 `workspace.disabled === true`，停止并告知用户，不绕过。
- 若该任务已有可继续的 Agent，直接 `POST /api/v1/agents/$AGENT_ID/messages` 传 `{"requestId":"msg-001","text":"..."}` 继续，不新建重复 Agent。

#### 第 2 步：复用实例或组合创建新实例 + Agent
```bash
# 路径 1：复用已有 environmentId，直接添加 Agent
curl -s -X POST "$AXIS_URL/api/v1/tasks/$TASK_ID/agents" \
  -H "Authorization: Bearer $AXIS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "requestId": "agent-launch-001",
    "environmentId": "已核实的实例ID",
    "name": "API 重构实现",
    "mode": "codex",
    "command": "codex app-server",
    "productId": "codex-native",
    "worktree": true,
    "worktreeName": "api-refactor"
  }'

# 路径 2：创建新实例并启动 Agent（当前 v1.1 须把从模板/有效配置取到的完整 config 填入）
curl -s -X POST "$AXIS_URL/api/v1/tasks/$TASK_ID/workspace-launch" \
  -H "Authorization: Bearer $AXIS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "requestId": "ws-launch-001",
    "name": "Axis API 重构",
    "workspaceId": "已核实的模板ID",
    "config": {
      "runtime": "ssh",
      "serverId": "已核实的serverId",
      "image": "",
      "repository": "git@github.com:org/repo.git",
      "ref": "main",
      "directory": "",
      "session": "",
      "agentCommand": "",
      "context": "",
      "namespace": "default",
      "secretRef": "",
      "imagePullSecret": ""
    },
    "agent": {
      "name": "API 重构实现",
      "mode": "codex",
      "command": "codex app-server",
      "productId": "codex-native",
      "worktree": true,
      "worktreeName": "api-refactor"
    }
  }'
```
> 提示：Git 并行任务用 `worktree: true` + 唯一 `worktreeName`（与非空 `directory` 互斥）。省略 `agent` 只创建环境不执行任务。需要预检路径时调 `POST /api/v1/workspaces/$TASK_ID/preview`。

#### 第 3 步：轮询到真实状态
```bash
curl -s "$AXIS_URL/api/v1/workspace-environments/$ENV_ID" -H "Authorization: Bearer $AXIS_TOKEN"
curl -s "$AXIS_URL/api/v1/agents/$AGENT_ID" -H "Authorization: Bearer $AXIS_TOKEN"
curl -s "$AXIS_URL/api/v1/agents/$AGENT_ID/events?after=0" -H "Authorization: Bearer $AXIS_TOKEN"
```
- 初始响应仅为 `accepted`（`queued`/`preparing`），**必须轮询确认** `ready`/`running`/`failed` 后再汇报。
- 停止 Agent、工具权限审批、核对 `unknown` 投递与销毁环境需由用户在网页完成，`execute` Token 不具备这些权限。

---

### 场景 E：结束 / 完成 TODO 并生成交付文档

```bash
# 1. 先 GET 最新工单取准确 ETag
ETAG=$(curl -sI "$AXIS_URL/api/v1/tasks/$TASK_ID" -H "Authorization: Bearer $AXIS_TOKEN" | awk -F': ' 'tolower($1)=="etag"{print $2}' | tr -d '\r')

# 2. 原子创建交付文档 + 回填摘要与链接 + 关闭工单（done=完成，archived=结束归档）
curl -s -X POST "$AXIS_URL/api/v1/tasks/$TASK_ID/close" \
  -H "Authorization: Bearer $AXIS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $ETAG" \
  -H "Idempotency-Key: close-task-001" \
  -d '{
    "status": "done",
    "summary": "已完成 REST API 文档与工作流归档，核对全部接口契约。",
    "document": {
      "title": "交付记录：REST API 与 Skill 重构",
      "notes": "## 结果与结论\n...\n\n## 关键决策\n...\n\n## 验证与证据\n实际执行命令与结果（未执行须明示）\n\n## 产物链接\n- PR / 文件路径\n\n## 遗留与接续事项\n无"
    }
  }'
```

- 取消/提前结束用 `"status": "archived"`，在文档写明原因与接续事项，不伪称完成。
- 若工单下已有绑定 Agent 产出的轮次报告文档，关闭文档应汇总各轮结论并引用已有文档链接。
- 完成 Task **不会**自动停止 Agent 或删除 Workspace。

---

## 3. 标准变更反馈模板（每次写入后必用）

根据接口返回的 `change` 回执，只用 **1–3 句**（批量用表格）说清：**结果、完整路径、关键 `before → after`、完整同源链接、验证/待办**。不贴原始 JSON，不贴整篇长正文，时间换算为用户本地时区：

- **新建**：`已创建「项目 / 模块 / 标题」：P1，2026-12-03 18:00（Asia/Shanghai）截止。[打开工单]($AXIS_URL/tasks?focusTask=...)`
- **修改**：`已更新「项目 / 模块 / 标题」：优先级 P2 → P1，截止时间 12-02 18:00 → 12-03 18:00。[打开工单](...)`
- **启动执行**：`已受理「标题」的受管执行：Workspace preparing，Agent queued（待环境就绪）。[打开工单](...)`
- **完成交付**：`已完成「项目 / 模块 / 标题」并关联交付文档。[工单](...) · [交付文档](...)。验证：…；遗留：…。`
- **部分成功**：明确列出「已成功 / 失败原因 / 未执行项 / 建议恢复动作」。

---

## 4. 绑定 Agent 模式（环境含 `NEXUS_TASK_CONTEXT_URL` 与 `nxa_` 凭据）

当你是被 Axis 启动的 Agent 时，使用该专属闭环（每次请求前优先重新读取 `NEXUS_AGENT_TOKEN_FILE`，不长期缓存）：

1. **读上下文**：`GET $NEXUS_TASK_CONTEXT_URL`（`Authorization: Bearer <nxa_token>`），获取绑定 `task`、`revision`、`hierarchy`、`currentRound`、未读 `messages` 及各回调 URL。
2. **确认消息**：读取后 `POST $acknowledgeUrl`，传 `{"messageIds":[...]}`。
3. **汇报进展 / 提问**：`POST $eventsUrl`，传 `{"requestId":"...","kind":"assistant|waiting|running|idle","text":"..."}`；需用户选择时在 `kind: "waiting"` 下附 `questions`；可附最多 4 条 `suggestions`（仅作草稿建议，不构成执行授权）。
4. **合并正文（按需）**：经确认的设计方案通过 `PATCH $descriptionUrl`（`{"expectedRevisionId":"...","notes":"..."}`）按版本写回。
5. **提交本轮报告**：`POST $reportUrl`，传 `{"requestId":"...","roundId":"<currentRound.id>","summary":"...","verification":"...","remaining":"...","artifacts":["https://..."]}`。服务端原子生成本轮交付文档并回填 TODO，但**不会完成整个 Task**（返回 `taskCompleted: false`）；汇报时称“已提交本轮交付文档，等待验收”。

---

## 5. 错误处理与停止条件速查

| 状态码 | 动作 |
| --- | --- |
| `400 / 413 / 415` | 核对错误信息与 `/api/openapi.json` 修正字段、大小或 `Content-Type`，不原样重试 |
| `401` | 立即停止；绑定 Agent 重读凭据文件并用原 `requestId` 重试 1 次，仍失败则停止提示恢复 |
| `403` | 权限不足（如缺 `write` 或 `execute`），立即停止并告知用户所需权限 |
| `404` | 核对 ID、资源类型与删除状态，不猜测跨账号资源 |
| `409` | 区分原因：正文版本冲突须重读合并；直接 PATCH 关单须改走 `/close`；有未读消息须先读并 `ack`；**禁止换幂等键绕过** |
| `412` | `If-Match` 过期，重新 `GET` 对比并发修改后合并，不直接覆盖 |
| `429` | 按 `Retry-After` 等待（默认约 60 秒）后重试 |
| `5xx` / 超时 | `GET` 与带 `Idempotency-Key`/`requestId` 的写入按原参数重试最多 2 次；CAS 正文接口先 `GET` 核对结果 |

> 习惯打卡（`POST /api/v1/habits/{id}/check-ins`）与日报/周报（`/api/v1/reviews/{id}`）的精确字段见 [REST.md](./REST.md#八习惯与复盘接口)。
