# 创建受管 Workspace／Agent

业务 Task、命名模板（workspaceId）、实际执行实例（environmentId）、执行会话（agentId）是四个独立对象。Codex 本地 checkout 或聊天工作树不自动被 Nexus 管理。

## 授权与发现

需要用户授权的执行工作，以及「设置 → Agent API → 读写与执行」创建的 execute Token。它支持下列 `/api/v1` 受管接口；普通 read/write 和绑定 Agent 的 nxa_ 均不能使用。没有 execute 时说明缺少什么，不拿浏览器 Cookie 替代、不把 nxa_ 升权。

先用任务上下文确认完整路径和目标，再读取：

- `GET /api/v1/workspaces/{taskId}`：有效配置、继承路径、可复用环境和近期指令；匹配同连接的环境不一定属于本任务，核对 taskId、仓库和执行目标。
- `GET /api/v1/workspace-profiles` 或 `/{id}`：账号已有命名模板。workspaceId 是模板，不是实例。
- `GET /api/v1/tasks/{taskId}/agents`：是否已有适合继续的会话；需要继续就复用，不能因关网页或断线新建重复 Agent。
- `GET /api/v1/agent-products`、`/agent-providers`：实际产品与已有 Provider；不要猜模式、模型或命令。Provider 配置不会返回模型凭据。
- `GET /api/v1/tasks/{taskId}/agent-prompt`：当前任务 Prompt 草稿；通常使用默认任务指令，自定义时写清目标、范围、验收和产物要求。

节点 workspaceId、environmentId 按父链分别继承：缺省是继承，null 是显式不绑定，具体 ID 是覆盖；模板切换不等于切换实例。workspace.disabled=true 时不能绕过停用。没有合适模板或连接时说明缺项，让用户配置或明确环境选择，不凭空选择机器／仓库。此 API 不管理 SSH、集群或模型凭据。

## 选择创建路径

**复用现有实例添加 Agent**：核对实例 `GET /api/v1/workspace-environments/{environmentId}`，然后 POST `/api/v1/tasks/{taskId}/agents`，包括 requestId、environmentId、name、mode、command，其他字段按 OpenAPI。已有合适 Agent 时使用 `/api/v1/agents/{agentId}/messages` 的 `{requestId,text}` 继续。

**创建新实例及 Agent**：POST `/api/v1/tasks/{taskId}/workspace-launch`：

```json
{"requestId":"launch-stable-id","name":"导出开发","workspaceId":"已核实的模板ID","config":{"这里":"放完整的已核实 WorkspaceConfig"},"agent":{"name":"导出实现","mode":"codex","command":"codex app-server","productId":"codex-native","worktree":true,"worktreeName":"export-task"}}
```

示例 config 是形状说明，不能原样发送；从选定模板或有效配置取完整 config，并核对仓库 source、ref、serverId／kubeConnectionId、runtime 和持久路径。**workspaceId 只是模板标识，不会自动填充 config**。省略 agent 只创建环境，不会执行 Task。创建新实例不需要传 resourceId；这个字段用于关联现有远端资源，只在用户明确选择且已核实身份时使用。

Git 任务并行执行采用 worktree:true 和不重复的 worktreeName；它与非空 directory 互斥。非 Git 工作不强行创建 worktree。需要核对路径时，POST `/api/v1/workspaces/{taskId}/preview`，传 worktreeName，以及现有 environmentId，或新环境 config 和与 launch 相同的 requestId。预览是只读，SSH 可能需访问远端 HOME；不能把预览失败的占位值当成实际目录。

Nexus 记录的目录是执行机器／容器中的目录，不是 API 服务容器本地路径。执行环境必须已有 Node、选择的 CLI／SDK 和模型／Git 凭据。接口握手、queued 或 ready 不证明模型已完成任务。

## 追踪到真实执行状态

1. 保存返回的 environment.id、agent.id、requestId，按相同请求体和 ID 重试，服务端持久化创建意图并继续未完成步骤。不要为重试创建新的 Task 或新 requestId。
2. GET 实例直到 ready 或 failed；GET `/api/v1/agents/{id}` 核对 state、实际 directory／branch、currentRound 和错误。初次响应常为 queued／preparing，反馈为“已受理”。以合理间隔轮询，临时失败最多重试两次，不无限等待。
3. GET `/api/v1/agents/{id}/events?after=0`，保存 nextCursor，hasMore 时继续，或 GET `/conversation` 查看稳定对话。不要把一次 assistant 回复当成 Task 完成。
4. 后续工作经 `/messages` 发送，requestId 幂等。结果 unknown／待核对时停止重发并指出需要在工作台核对；不能换 ID 绕过保护。
5. Agent 的 report 自动创建交付文档并回填 TODO；用户授权完成整个 Task 时另外走业务 `/close`。停止 Agent、取消轮次、工具审批、恢复未知投递和删除环境继续使用网页登录入口，execute API 不开放这些控制。

执行接口每账号每分钟 120 次。新会话采用持久宿主，Nexus 部署／连接中断会恢复控制连接，不自动重发初始任务。普通工作 Token 不传入 Prompt、代码或日志，Nexus 会为被启动的 Agent 单独注入绑定凭据。
