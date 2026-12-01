# 跨平台通知系统

日期：2026-12-01。本文定义 Axis 的 Task、习惯和 Agent 通知，平台为 Tauri 桌面端（macOS / Windows）、Capacitor 移动端（iOS / Android）和 Web。实现状态和验证结果记录于文末；配置依赖与已验证能力必须分开说明。

## 目标与用户行为

- Task 提醒独立于开始／截止日期，支持开始时、截止时、提前若干分钟和自定义时间；没有显式提醒的旧任务不自动弹窗。
- Agent 完成一轮、报告阶段成果、请求授权／回答和执行失败时产生通知。阶段成果必须是结构化报告，不从终端文字猜测完成。
- 通知中心保存事件并支持已读；点击定位到 Task 或 Agent。系统通知是否显示、响铃由系统权限、专注模式和设备状态决定。
- 用户可按类别开关、设置本地免打扰时段及选择本设备是否接收系统通知。前台正在查看的 Agent 不重复弹系统横幅。
- 本地空间仍可设置 Task 定时提醒；服务端推送要求登录和联网。系统授权只能由用户点击触发。

## 两条投递路径

```mermaid
flowchart TD
  Task[Task 提醒配置] --> Planner[共享时间规划与取消]
  Habit[习惯提醒] --> Planner
  Planner --> OS[移动端操作系统定时通知]
  Planner --> Desktop[桌面后台驻留调度]
  Task --> Scheduler[服务端持久任务调度]
  Agent[Agent 状态 / 阶段报告] --> Inbox[SQLite 通知记录]
  Scheduler --> Inbox
  Inbox --> Outbox[按设备的持久投递队列]
  Inbox --> Client[已登录客户端增量读取]
  Outbox --> APNs[Apple APNs]
  Outbox --> FCM[Android FCM]
  Client --> Native[Tauri / Web 通知]
```

本地定时提醒不依赖网页定时器。Capacitor 预先登记未来通知，系统负责锁屏或进程不运行时的显示。桌面首版使用保持运行的 Tauri 进程；关闭窗口隐藏到菜单栏／托盘，显式退出停止桌面调度。完全退出后的桌面远程推送需要 APNs macOS / Windows 原生激活适配，不把 Tauri 的即时通知插件等同于远程推送服务。

移动端 Agent 推送使用系统可见的 alert 通知，不依靠后台 JavaScript、静默推送或持续 SSE。Web 关闭页面后的 Web Push 是单独的传输通道，当前 HTTP IP 入口不满足其安全上下文要求；在线页面保留通知中心和可用时的浏览器通知。

## 领域模型与身份

### Task 提醒

Task 增加可选 `reminders` 数组，每项有稳定 `id`：

- `{ id, kind: 'start' | 'due', offsetMinutes }`：相对时间，负偏移表示提前。
- `{ id, kind: 'absolute', at }`：UTC epoch 毫秒的自定义时间。

最多 8 项；UTC 时间与现有 Task 字段一致。文本节点、项目、已完成、归档、软删除任务不触发。时间变更产生新 occurrence key，取消旧计划；仅标题变更更新展示文字。服务端使用已同步的数据，本地离线修改在同步前不能撤销其他设备的旧提醒。

Occurrence key 包含 owner、taskId、reminderId、触发时间。提醒完成／取消不会修改任务状态。延后通过通知中心创建新的明确提醒时间，保留原通知历史。

### 通知事件

记录包含 `id / ownerId / key / kind / title / body / taskId / agentId / createdAt / expiresAt / readAt`。类型为 `task.reminder`、`agent.completed`、`agent.stage`、`agent.input`、`agent.failed`。ID 使用数据库顺序用于增量游标；业务 key 在 owner 范围唯一。

Agent 完成以 runId 为幂等边界，输入请求以 permissionId 为边界，阶段报告以报告 ID 为边界。重连、宿主事件重放、页面刷新不会产生第二个业务通知。失败事件只使用有限摘要，默认锁屏展示通用说明，避免泄露终端输出、凭据或完整任务内容。

### 设备与偏好

设备以随机安装 ID 登记，并由服务端认证确定 owner，客户端不能替其他用户登记。存储 provider、token、平台、更新时间、开关和租约；API 不返回 token。重复登记同一 token 时解除旧绑定。账号切换／退出撤销本设备绑定；应用内展示和点击导航只接受当前账号。已经被系统推送服务接受的在途通知无法保证撤回，锁屏上已展示的通知也可能保留至用户清理；默认关闭内容预览降低该窗口的内容暴露。

推送凭据仅在服务器安全文件或环境变量中读取，不进入 CRDT、Web bundle、Git、日志和 API 响应。推送 token 也不进入 CRDT 或业务 JSON 导出，完整 data 备份包含通知与设备记录，应按敏感备份保管。

## 调度、事务与可靠性

1. Agent 持久状态／事件写入时，同步生成通知记录；通知记录与投递队列共享 SQLite 事务。
2. Task 调度读取服务端同步文档并在 SQLite 保存 occurrence。服务重启后根据持久任务时间补偿近期到期事件；过期提醒只保留历史或跳过，不集中轰炸。
3. 推送 worker 按设备执行，失败指数退避；保留 attempts、nextAttemptAt 和有限错误代码。网络超时有上限，单个失败不阻塞其他设备。
4. APNs / FCM 接受不代表用户实际看到。失效 token 禁用；凭据缺失显示“未配置”，不伪装投递成功。
5. 客户端使用业务 key 去重。移动端 Task 由本地通知负责，默认不同时发送同一 Task 的远程横幅；服务端记录仍供通知中心查阅。Agent 推送与前台读取使用同一业务 key；移动端前台通过应用内提示展示，桌面通过轮询展示，避免双通道横幅。
6. 多设备允许各自提醒；不将 A 设备“发送成功”当作 B 设备已展示。已读是账号状态；投递状态是设备状态。
7. 本地通知队列按触发时间排序，Task 与习惯共享容量，保留少量系统空间。滚动补充，启动、恢复前台、数据变更、权限变化时协调。iOS 的有限 pending 容量意味着长时间不打开 App 后远期本地计划可能未登记。
8. 定时器与监听器在退出／切账号时清理；过时异步操作必须检查 owner 和 generation，不能把旧账号通知带进新账号。

## API 与平台边界

认证沿用 HttpOnly cookie、原有来源校验和 `X-Cortex-User`，不放宽生产来源或 Cookie 规则。

- `GET /api/notifications`：分页／增量读取本账号通知，包含未读数量。
- `POST /api/notifications/read`：标记指定通知或当前全部已读。
- `GET/PUT /api/notifications/preferences`：类别、免打扰、时区与预览偏好。
- `GET /api/notifications/status`：只返回传输可用性，不返回凭据。
- `PUT/DELETE /api/notifications/devices/:id`：登记／撤销本设备。
- Agent 阶段沿用有任务范围认证的 report API；新增通知副作用不改变任务完成状态。
- Task REST / OpenAPI / 导入验证同时接受提醒配置；旧客户端可忽略新增字段。

`packages/platform` 负责权限、立即展示、计划协调、点击事件和原生推送注册。业务层只使用 Task / Agent ID，平台适配器不解释 Agent 文本。通知点击先核对账号，再导航；不能通过通知触发未经用户确认的授权操作。

### iOS

沿用 Capacitor Local Notifications，新增 Push Notifications。原生工程生成脚本幂等配置 AppDelegate 注册回调和 aps-environment entitlement；使用支持 Push Notifications 的签名团队与 profile。服务端 APNs 使用 HTTP/2、ES256 JWT，支持 development / production 环境。普通 alert 不需要滥用后台运行权限。

### Android

沿用 Capacitor，配置 Firebase 项目与 `google-services.json`，服务端使用 FCM HTTP v1 和服务账号。Android 13+ 通知权限、精确定时权限和省电模式独立处理。没有 Google 服务的设备需要目标厂商通道；不能声称 FCM 覆盖所有国内 Android。

### macOS / Windows

接通 Tauri 权限和即时通知，增加菜单栏／托盘的打开与退出操作，关窗隐藏。使用安装后的应用验证品牌和通知权限。Windows 的完整安装包和 macOS 的签名包需要各平台构建环境；Linux 上的 TypeScript 与配置检查不能替代目标平台编译和真机检查。桌面通知点击和高级操作按插件实际能力降级，通知中心始终能定位到对象。

## UI 与交互

遵循 `UI_ENGINEERING_SPEC.md`；基于已有 Token（P0）、现有面板尺寸与布局（P1）添加控件，不改变导图画布（P2）。

- Task 详情增加“提醒”编辑区：无提醒、相对日期、自定义日期，清楚显示没有对应日期的情况。
- 设置页统一管理系统授权、通知分类、免打扰、锁屏预览和本设备接收。
- 全局通知入口提供未读数量、空状态、列表、已读操作和来源跳转；键盘可用，小屏不溢出。
- 错误反馈使用现有危险色 Token；权限拒绝提供系统设置指引，不反复自动弹授权框。

## 部署、迁移与回滚

仅新增可选 CRDT 字段和 SQLite 表，不重置 data、用户账号、任务或浏览器数据库。旧服务可忽略新字段；回滚前备份新数据，不使用旧备份覆盖新成果。

按 RUNBOOK：先完成构建和临时实例回归，保留旧镜像，停止服务后完整备份 data，再通过现有 `docker compose --env-file .env.local` 替换 axis。保留来源和 Cookie 配置。线上仅做只读健康、资源和页面检查。

原生插件变化必须重新构建安装包。服务端上线不会自动改变已经安装的 iPhone／Mac 二进制。APNs／FCM 缺少凭据时仍提供通知中心及本地提醒，并在状态接口、设置页和交付说明中准确报告。

## 验收

- 核心：相对／绝对时间、改期、删除、完成、无日期、重复项、跨时区、非法导入。
- 服务端：账号隔离、状态／报告幂等、事务回滚、重启补偿、重试、过期、失效 token、撤销绑定、免打扰。
- 平台：权限不自动弹窗、Task 与习惯共享容量、账户切换竞态、通知点击、重复展示抑制。
- UI：桌面／手机、浅色／深色、长标题、空列表、未读徽章、键盘焦点和错误状态。
- 原生：真机前台／后台／锁屏、App 完全退出、关闭窗口与显式退出、网络恢复、APNs 沙箱／生产签名。外部凭据未提供或目标平台不可用时，列明未验证项。
- 必要检查：`pnpm lint:ui`、`pnpm typecheck`、`pnpm test`、`pnpm build`，相关独立实例 E2E；生产禁止新增测试账号或修改用户任务。

## 实现与验证记录

实现已落地，代码与验证状态如下（2026-12-01）：

| 层 | 主要文件 | 实际行为 |
|---|---|---|
| 领域 | `packages/core/src/notifications.ts`、`types.ts`、`validation.ts` | 可选 Task 提醒、共享时间规划、分类及免打扰校验 |
| 服务端 | `apps/server/src/notifications/{store,service,push,schema}.ts` | SQLite 通知与 outbox、会话绑定、轮询、重试、APNs / FCM 发送及 OpenAPI |
| 事件接入 | `db.ts`、`agents/store.ts`、`agents/service.ts`、`sync.ts` | 完成／失败／输入／阶段成果通知，读取离线持久任务，事务内写入 |
| UI | `apps/web/src/features/notifications/` | 任务提醒编辑、通知中心、分页已读、延后、偏好与设备权限；离线已读提升为服务器 ID 后自动补回执 |
| 平台 | `packages/platform/src/{notifications,push}.ts` | 共享本地排期容量、权限、点击、Tauri 即时展示、Capacitor 注册和前台提示 |
| 原生配置 | `apps/desktop/src-tauri/`、`apps/mobile/scripts/configure-push.mjs` | 托盘驻留、Windows 打包配置和可信本地来源识别、iOS entitlement／回调、Android 权限 |

增量通知积压按游标逐页读取；周期性已读快照不推进该游标，避免跳过积压事件。手机本地排期保留系统仍报告 pending 的过期请求，避免 Android 延迟投递被协调器提前取消。Agent 回归暴露 tmux 的 `pane_dead` 早于退出码可见的竞态，已增加最多 1 秒的身份校验重读，保持准确失败状态。

### 自动化验证

- `pnpm typecheck`、`pnpm lint:ui`、`pnpm build`、`git diff --check` 通过。
- `pnpm test`：506 项通过，2 项原有环境依赖测试跳过；Core 137、Server 187、CRDT 87、Web 95。全量包含 41 项 Agent 回归。
- 服务端覆盖原子回滚、幂等、账号隔离、设备撤销、持久重试、免打扰、过期、Task 补偿及真实 JWT 签名校验。APNs / FCM 网络响应使用 mock，不能替代供应商真机验收。
- 原生生成配置回归通过：重复同步不重复插入，保留自定义 entitlement，保留同一 entitlement 文件中已有的其他能力。
- 独立临时实例 Chromium E2E：4 项通过，覆盖原有习惯提醒、Task 编辑／已读／延后、偏好持久化及服务端通知账号隔离。
- WebKit 已尝试运行，但本机 WPE EGL display 初始化失败，浏览器在创建页面前退出，未完成该引擎验证。

### UI 视觉审查

- [x] P0：新增样式使用共享语义 Token，`lint:ui` 通过；浅／深色沿用已校验的正文及辅助文字颜色，时间与数量采用等宽数字。
- [x] P1：沿用侧栏、页边距和 TaskInspector；P2 不涉及导图画布变化。
- [x] 桌面浅色（1280×720）和手机深色（390×844）截图复查：长中英文标题限制两行，正文截断，无横向溢出或多重边框；空通知列表已有提示，徽章显示上限为 999+（手机导航 99+）。
- [x] 输入／按钮沿用共享组件的 Hover / Active / Focus / Disabled 状态；新增导航有当前页状态，自定义行使用全局 focus-visible。新交互没有超过规范的动画。
- [x] 圆角沿用共享尺寸，控件不形成不符合公式的共心双层容器。

截图由 `e2e/specs/notifications.spec.ts` 生成到 `e2e/test-results/`，作为本次人工审查证据；后续可用同一命令复现。

### 配置与平台验收边界

APNs 尚未配置（用户明确选择先实现并提供步骤），FCM 也未提供凭据。本次没有发送真实远程推送。接入见 [NOTIFICATION_SETUP.md](NOTIFICATION_SETUP.md)。当前主机无 Rust／Xcode／Windows 工具链，没有生成或安装新的原生二进制；Mac/iPhone/Android/Windows 的实际系统权限、签名、后台、锁屏、点击与退出行为仍需在对应构建机和设备验收。Web／服务端上线不表示已安装 App 自动获得新插件。

Web 页面关闭后的 Web Push、桌面显式退出后的系统后台推送和非 GMS Android 厂商通道未实现，属于本文明确列出的扩展边界，不作为已交付能力。


### 本次 Web／服务端发布记录

- 发布号：`notifications-20261201T143040Z`；基点 `304406e3c671c4e851afebf57b3c3694a483d704`，镜像明确标记 `axis.source.dirty=true`，没有把未提交实现冒充为该提交内容。
- 线上入口：[Axis](http://115.190.3.4:30090)。容器 `axis` 已替换且为 healthy；容器内和公网的健康、静态 JS/CSS、通知／设置路由、未登录 API 401、OpenAPI 均通过。Chromium 对线上通知中心、设置和手机布局的只读检查通过，无页面脚本错误，没有创建测试账号或修改用户任务。
- 镜像：`axis-release:notifications-20261201T143040Z`；运行镜像 ID 为 `sha256:bcddc9fd2748f8aacf594f44c81e6ced4a89081433f759cb05bcbb938a4c2cec`。
- 回滚镜像：`axis-rollback:notifications-20261201T143040Z`。停服后完整数据备份：`/home/wuzh/axis/backups/notifications-20261201T143040Z/data.tgz`，已校验归档；原 Compose／环境文件和现有部署文件逐字节一致。
- 同目录受限保存源码快照、差异、构建产物、SHA-256 摘要、测试／发布日志和视觉审查截图。Docker 内重装依赖下载停滞后，使用已经通过检查的本机构建产物制作同一 Node 22 Alpine 运行层；服务端 esbuild 目标仍为 node22，候选镜像在独立匿名数据卷预检通过后才替换生产。原生二进制不在该镜像发布范围内。
