# Agent 通信与共享 App Server 架构

更新：2026-12-01。**第 1～3 节描述当前实现；第 4～8 节是迁移目标，尚未接入线上。**

当前 Codex Agent 已使用官方 App Server 协议。要迁移的是服务实例的共享、会话归属与多客户端接入，而不是把 tmux 输出换个名字。用户已确定：**Workspace 自动选择兼容 App Server，创建 Agent 时显示选择结果，必要时在高级选项改选。**

## 1. 当前部署与连接

```mermaid
flowchart TB
  subgraph Browser[浏览器]
    Chat[Agent 对话]
    Terminal[xterm 终端]
  end
  subgraph Product[Axis Docker 容器]
    API[REST / SSE / WebSocket]
    DB[(账号、消息、Run、事件)]
    Commands[短命令等待队列]
  end
  subgraph Execution[执行主机：当前账号的 SSH 用户]
    HostA[持久 Agent 宿主 A]
    HostB[持久 Agent 宿主 B]
    ServerA[独立 Codex App Server A]
    ServerB[独立 Codex App Server B]
    Shell[tmux Shell：同工作目录]
  end
  Chat -->|REST 发消息 / 回答| API
  API -->|SSE 消息 / 工具 / 审批| Chat
  API <--> DB
  API <-->|持续 SSH 通道| HostA
  API <-->|持续 SSH 通道| HostB
  HostA <-->|stdio JSON-RPC| ServerA
  HostB <-->|stdio JSON-RPC| ServerB
  API --> Commands
  Commands -->|短 SSH：路径 / Git / 身份检查| Execution
  Terminal <-->|WebSocket| API
  API <-->|独立 SSH PTY| Shell
  ServerA & ServerB <-->|配置的代理| Model[模型服务]
```

SSH 负责到达执行环境和管理文件／进程。模型请求由远端 Codex 发出。原生对话是结构化事件流，不通过定时截取 tmux 屏幕生成；旧 tmux Agent 保留兼容路径。Docker 在主机上经容器 exec 进入，直连 Kubernetes 使用集群 exec 通道。

## 2. 当前用户交互时序

```mermaid
sequenceDiagram
  actor User as 用户
  participant UI as 网页
  participant Axis as Axis 服务
  participant DB as 消息与 Run 存储
  participant Host as 远端持久宿主
  participant Codex as Codex App Server
  User->>UI: 发送消息
  UI->>Axis: POST 消息 + 幂等 ID
  Axis->>DB: 保存消息与执行记录
  Axis->>Host: host/turn
  Host->>Codex: turn/start(threadId, input)
  Codex-->>Host: 文本增量 / 工具事件
  Host-->>Axis: 有序事件 + 执行回执
  Axis->>DB: 更新消息投影与 Run
  Axis-->>UI: SSE 增量
  opt 需要审批或澄清
    Codex-->>Host: 审批 / 选择题请求
    Host-->>Axis: 待回应请求
    Axis-->>UI: 问题卡
    User->>UI: 回答
    UI->>Axis: 提交请求对应的答案
    Axis->>Host: host/answer
    Host->>Codex: 原请求的响应
  end
  Codex-->>Host: turn/completed + 最终状态
  Host-->>Axis: completed / failed / cancelled
  Axis-->>UI: 更新本次执行状态
```

Agent 通过任务范围 REST 凭据读取 Task 或写回报告，是另一条业务回调链路。它不替代 App Server 会话协议。`turn` 结束不自动把 Task 标为已完成。

## 3. 故障在哪一层

### 历史读取与诊断分页

打开 Agent 时，浏览器通过 `GET /api/agents/:id/conversation` 读取 Axis SQLite 的 `agent_conversation` 投影，再以返回的事件高水位订阅 SSE；浏览器不直连 Codex、模型服务或 SSH。打开页面本身不发 `thread/read`，读取已保存历史不依赖远端 Agent 在线。

2026-12-01 核查发现：原生 Agent 的 stderr 与对话共用最近 100 条的分页预算，前端再折叠 stderr，导致持续的模型目录超时把正文挤出首页。编译缓存 Agent 仍保存 29 条助手消息和 4 条用户消息，但当时首页 100 条全是日志。问题在分页而非历史删除。修复后原生正文和诊断各最多 100 条、各有游标；`before` / `hasMore` 对应正文，`diagnosticsBefore` / `hasMoreDiagnostics` 对应诊断。返回的 `items` 合并两页并按原序列排序。诊断区独立加载更早记录，离线缓存也分别保留正文和日志；旧 tmux 快照行为保持兼容。真实 `error` 不按 stderr 过滤，原始数据不删除。

当前历史能力仍有边界：Codex Provider 只在启动／恢复时消费 `thread/resume` 返回的 turns，没有通用的原生历史对账入口；原生 `userMessage` 尚未映射，Axis 自己发送的用户消息从本地队列记录生成。因此当前产品不能承诺自动导入外部 CLI 的完整会话。宿主事件重放用于补齐 Axis 断连期间的事件，不等于多客户端共享会话。后续共享服务迁移仍需完成原生用户消息映射、稳定 ID 去重与历史对账。

2026-12-02 复查：前一晚 22:30（Asia/Shanghai）的通知发布来自另一源码工作区，覆盖了分页修复；线上 bundle 不再包含 `diagnosticsBefore`，既有 Agent 首屏再次只有日志。CLI `resume` 仍能查看原生记录，与 Axis 的历史查询缺陷并不冲突；`open in another app` 是会话占用提示，不能作为读取已保存历史失败的原因。修复需整合到实际发布源码并保留通知版本，不能仅重复部署孤立 worktree。

### 运行错误与恢复证据

```mermaid
flowchart LR
  Event[收到日志或错误] --> Origin{来源}
  Origin -->|Axis 短命令执行器| SSH[SSH 队列满 / 排队超时]
  Origin -->|Codex stderr| Catalog[模型目录刷新超时]
  Origin -->|协议执行结果| Run[Run 失败 / 中断]
  SSH --> Check[检查请求结果与后续恢复]
  Catalog --> Network[检查执行环境代理与目录请求]
  Run --> Current[展示本次失败及恢复入口]
  Check --> Evidence{后续是否成功执行或重新握手}
  Evidence -->|有| History[折叠为历史连接提示，保留时间和原文]
  Evidence -->|无| Visible[保留可见错误，不推断已恢复]
  Network --> Logs[保留诊断记录，不能单独判定任务失败]
```

2026-11-28 只读核查：UI Agent 的最后一条 SSH 繁忙记录为 **00:43（Asia/Shanghai）**，最后一条模型目录超时为 **01:47**；14:32 发布后至本轮核查没有新增上述记录。当前 UI Agent 为 idle、无当前错误。界面应表达“保存过这些日志”，而不是一直显示成正在发生的故障。

恢复证据取成功 Run 的完成时间，或原生 Provider `open` 返回后写入的 `connectionVerifiedAt`。不能使用 Agent 的通用 `updatedAt`，修改名字或打开详情并不代表 SSH 恢复。真实历史中存在“执行已完成 → 短暂 SSH 错误 → 重新连接”的顺序，因此不能只查后续是否又执行过任务。

短 SSH 命令上限为每账号 4／全局 32；等待上限每账号 32／全局 128，等待时间计入操作超时。长连接另有连接限制。排队只能吸收短时突发，不能保证永远不会过载。

## 4. 目标：App Server 是可复用的服务实例

```mermaid
flowchart LR
  Web[Axis 网页] <-->|REST / SSE| Gateway[Axis 会话管理]
  CLI[终端 Codex CLI] <-->|连接同一端点| Runtime
  Gateway <-->|SSH 安全通道与协议连接| Runtime
  subgraph Boundary[同一账号与兼容执行边界]
    Runtime[共享 Codex App Server]
    Runtime --> ThreadA[Thread A]
    Runtime --> ThreadB[Thread B]
    ThreadA --> WorkA[Agent A 的 worktree]
    ThreadB --> WorkB[Agent B 的 worktree]
  end
  Runtime <-->|同一 Provider 身份与代理| Models[模型服务]
```

App Server 管理多个 thread；Agent 保持自己的 Task、thread、工作目录、Prompt、消息和任务凭据。共享服务不会把多个 Agent 的上下文合并。不同 Harness 使用各自原生服务或 SDK，Codex App Server 不作为 Claude／ACP 的通用替代。

```mermaid
erDiagram
  AXIS_ACCOUNT ||--o{ WORKSPACE : owns
  AXIS_ACCOUNT ||--o{ APP_SERVER : owns
  WORKSPACE ||--o{ APP_SERVER_BINDING : offers
  APP_SERVER ||--o{ APP_SERVER_BINDING : available_via
  APP_SERVER ||--o{ AGENT_SESSION : hosts
  AGENT ||--o{ AGENT_SESSION : generations
  AGENT ||--|| WORK_AREA : uses
  AGENT_SESSION ||--|| NATIVE_THREAD : maps_to
  NATIVE_THREAD ||--o{ TURN : contains
```

App Server 记录：所属账号、执行边界、Provider 配置引用、协议与版本、连接端点引用、managed/external、身份指纹、健康状态、关联 Workspace 和活动 thread 引用。端点／凭据只由服务端解析，不在浏览器保存明文 Token。现有 `ProviderInstance` 是产品配置档案，不能直接当成真实运行进程。

## 5. 创建 Agent 时自动选择

```mermaid
flowchart TD
  Create[选择 Workspace、Agent 产品与工作目录] --> Override{高级选项是否改选}
  Override -->|是| Validate[重新验证所选实例兼容性与账号归属]
  Override -->|否| Binding[读取 Workspace 的 App Server 绑定]
  Binding --> Filter[按执行身份、命名空间、凭据与代理筛选]
  Filter --> Available{存在健康兼容实例}
  Available -->|有| Reuse[复用实例]
  Available -->|无| Provision[按 Workspace 策略准备受管实例]
  Validate -->|兼容| Reuse
  Validate -->|不兼容| Explain[解释原因，保持创建表单]
  Reuse --> Preview[显示实例名称与来源]
  Provision --> Preview
  Preview --> Thread[创建独立 thread + worktree]
  Thread --> Start[投递初始 Prompt]
```

默认无需用户填写 App Server 地址。创建表单显示“App Server：自动 · 实例名称”，高级选项可选该 Workspace 可用的兼容实例或创建专用实例。已有 Agent 的绑定只通过迁移流程改变，修改 Workspace 默认值不改动正在运行的会话。

| 共享条件 | 不兼容时的行为 |
| --- | --- |
| Axis 账号相同 | 拒绝跨账号候选，不能只按 host 合并 |
| machine-id、执行 UID、容器／Pod 身份及文件可见范围兼容 | 创建独立实例；相同 SSH 主机不等于相同环境 |
| Provider 登录身份、配置目录、启动命令和协议版本兼容 | 分开实例；不能静默切换模型账号 |
| 代理与进程级环境一致 | 分开实例或显式维护，不为新增 Agent 重启已有实例 |
| 工作目录、MCP、权限配置可按 thread 正确隔离 | 不满足时保留专用实例 |

逐步开放跨 Workspace 共享。第一阶段可在单个 Workspace 的执行边界内复用，避免销毁某个环境时连带终止其他环境的 Agent。Namespace 名称或 worktree 名称本身不是权限隔离证明。

## 6. CLI 与 Axis 共用会话

```mermaid
sequenceDiagram
  participant CLI as 终端 CLI
  participant Axis as Axis
  participant Server as 同一 App Server
  participant DB as Axis 消息投影
  Axis->>Server: initialize + resume(threadId)
  CLI->>Server: 连接同一端点 + resume(threadId)
  CLI->>Server: 用户输入
  Server-->>Axis: 原生用户消息与 turn 事件
  Axis->>DB: 按原生 ID 去重写入，来源 CLI
  Server-->>CLI: 流式输出
  Server-->>Axis: 同一流式输出
  opt 两端几乎同时回答同一审批
    CLI->>Server: 第一个有效答案
    Axis->>Server: 第二个答案
    Server-->>Axis: 已处理 / 过期
    Axis->>DB: 对齐已处理状态，不重复执行
  end
```

实际实现必须按安装版本验证事件订阅、历史分页和多客户端审批行为；不能假定所有通知都向所有连接广播。Axis 按 `threadId / turnId / itemId` 路由并去重，CLI 发起的执行也要出现在会话历史中。CLI 正在执行时，Axis 服从原生 busy／steer 能力，不启动第二个 writer；用户明确选择排队或支持的 steering。断线后的审批和外部输入通过原生状态与历史补齐。

Axis 自动创建的“打开 Codex CLI”入口应连接所绑定 App Server，再选择同一 thread。普通 Shell 保留为单独入口。直接在另一个独立 App Server 上 `resume` 同一历史 ID，仍可能触发只读保护。`codex --remote` 是可使用的官方入口；与官方 App 远程连接的自动发现也需验证，不能仅因 CLI 可连接就宣称 App 会自动连接该自定义实例。

## 7. 旧会话迁移与服务生命周期

```mermaid
stateDiagram-v2
  [*] --> Dedicated: 现有独立 App Server
  Dedicated --> Deferred: 正在执行或等待审批
  Deferred --> Dedicated: 保留原会话
  Dedicated --> Quiescing: 空闲且确认可迁移
  Quiescing --> Checkpoint: 暂停投递并保存 thread、目录、凭据引用、事件游标
  Checkpoint --> ReleaseOwner: 正常结束旧 Provider 并验证退出
  ReleaseOwner --> AttachShared: 在兼容共享实例 resume 同一 thread
  AttachShared --> Verify: 对齐历史、状态、审批及凭据
  Verify --> Shared: 更新绑定与 generation，恢复接收新消息
  AttachShared --> Recovery: 连接或验证失败
  Verify --> Recovery: 不兼容或缺失数据
  Recovery --> Dedicated: 原配置恢复，禁止自动重发 Prompt
```

迁移前检查 provider、CODEX_HOME、存储格式及版本；无法原位恢复时保留专用模式，不用 fork 冒充同一会话。任务范围凭据必须按 thread 注入／提供，不能让共享进程继承第一个 Agent 的 `NEXUS_AGENT_TOKEN` 并供其他 thread 使用。停止单个 Agent 只停止对应执行并释放会话订阅，不能 kill 共享进程。

```mermaid
flowchart TD
  Stop[停止或销毁 App Server] --> Managed{Axis 是否拥有实例}
  Managed -->|外部实例| Detach[仅解除关联与本地连接]
  Managed -->|受管实例| References[列出全部 Agent、CLI、Workspace 引用]
  References --> Active{仍有活动执行或待处理审批}
  Active -->|有| Drain[拒绝直接停止，先进入 draining 并处理引用]
  Active -->|无| Identity[核验进程出生标识、socket 与账号归属]
  Identity --> Shutdown[正常关闭服务，保留历史与数据]
  Shutdown --> Data{单独选择删除数据}
  Data -->|否| Retain[保留可恢复存储]
  Data -->|是| Guard[检查归属及未提交／未推送数据后清理]
```

## 8. 迁移交付顺序与验收

```mermaid
flowchart LR
  Registry[实例注册、兼容性与归属校验] --> Shared[共享连接与按 thread 路由]
  Shared --> Create[Workspace 自动选择与高级改选]
  Create --> Dual[CLI 双入口、外部消息与审批同步]
  Dual --> Migrate[空闲旧会话迁移及回退]
  Migrate --> Operate[引用计数、draining、销毁与诊断]
```

验收需覆盖：两个 Agent 不串消息／目录／任务凭据；跨账号拒绝；CLI 与 Axis 都能查看和输入；审批只执行一次；停止一个 Agent 不影响另一个；服务重启不重发任务；迁移保留原 thread 和历史；共享环境销毁能列出全部影响。以上未通过前，不能把注册表或一个“选择 App Server”的空控件视为迁移完成。

官方协议依据：[App Server](https://learn.chatgpt.com/docs/app-server)、[Remote connections](https://learn.chatgpt.com/docs/remote-connections)。具体当前部署能力仍以 [实现记录](AGENT_IMPLEMENTATION.md) 为准。
