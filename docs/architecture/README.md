# Axis 架构

先看 [Agent 通信与共享 App Server 架构图](APP_SERVER_ARCHITECTURE.md)：当前部署、消息时序、故障分层、共享实例关系、自动选择、CLI 双入口与迁移状态机。文档明确区分已实现和迁移目标。

```mermaid
flowchart LR
  UI[任务 / Agent 对话 / 终端] --> Axis[Axis：账号、业务与执行记录]
  Axis --> Runtime[执行环境：SSH / Docker / Kubernetes]
  Runtime --> Harness[Harness：Codex App Server / Claude SDK / ACP]
  Harness --> Models[模型服务]
```

- [Agent 系统设计](AGENT_SYSTEM_DESIGN.md)：领域模型、执行协议、Workspace、隔离、恢复和生命周期。
- [Agent 实现与验证记录](AGENT_IMPLEMENTATION.md)：设计到源码的对应关系、能力边界、测试及发布。
- [跨平台通知系统](NOTIFICATION_SYSTEM.md)：Task 定时提醒、Agent 阶段事件、通知中心、原生推送和平台能力边界。
- [通知部署与原生接入](NOTIFICATION_SETUP.md)：APNs / FCM 凭据、原生签名、安装包构建和真机验收步骤。
- [Agent UI 设计](../ui-design/AGENT_UI_DESIGN.md)：界面布局与交互规范，保留在 `ui-design`。

架构文档描述系统职责和不变量；UI 文档描述用户如何操作。两者互相引用，不再将系统设计放在 UI 目录。
