# 通知部署与原生接入

设计见 [NOTIFICATION_SYSTEM.md](NOTIFICATION_SYSTEM.md)。服务端通知中心不需要外部推送凭据。Task 和习惯本地通知需要用户授权及包含 Local Notifications 插件的安装包；Agent 锁屏通知另需下列配置。

## Apple APNs

1. 使用具备 Push Notifications 权限的 Apple Developer 团队。在 Apple Developer 的 Identifiers 中为实际 App ID 开启 Push Notifications，并更新 provisioning profile。当前 iOS bundle ID 是 `app.cortex.ios`。
2. 在 Keys 中创建允许 APNs 的签名 key，记录 Team ID、Key ID；将下载的 `.p8` 放在服务器受限目录。不要提交到 Git、发在聊天中、写入前端环境变量或日志。
3. 当前容器挂载 `data/` 到 `/app/data`，默认读取 `/app/data/notifications/config.json`，因此无须改变现有 Compose 的来源／Cookie 配置。当前生产目录是 `/home/wuzh/axis`（不是源码目录 `/home/wuzh/cortex`）；主机上创建 `/home/wuzh/axis/data/notifications/`（0700），配置和密钥设为 0600，确认容器运行账号可读。示例中的值均是占位符：

```json
{
  "apns": {
    "teamId": "YOUR_TEAM_ID",
    "keyId": "YOUR_KEY_ID",
    "keyFile": "AuthKey.p8",
    "topic": "app.cortex.ios"
  }
}
```

`keyFile` 相对 `data/notifications/` 解析，也可以是容器内的绝对路径。可用 `AXIS_PUSH_CONFIG_FILE` 指定配置文件，但其相对密钥路径仍以 `data/notifications/` 为基准。worker 每批重新读取配置；文件更新不需要重置数据。状态页“已配置”仅代表配置项和文件存在，最终有效性需真机发送验证。

4. 在 Mac 上首次生成 iOS 工程后同步：

```bash
pnpm --filter @axis/mobile add:ios
AXIS_IOS_PUSH=1 VITE_AXIS_APNS_ENVIRONMENT=development pnpm --filter @axis/mobile sync
pnpm --filter @axis/mobile open:ios
```

`add:ios` 仅首次运行。`configure-push.mjs` 幂等添加 AppDelegate 的注册成功／失败回调，并在显式 `AXIS_IOS_PUSH=1` 时添加 `AxisPush.entitlements` 和签名引用。已有其他 entitlements 时脚本停止，需把 `aps-environment` 合并到原文件以保留其他能力，不能覆盖原文件。没有开发者团队时，可不设置 `AXIS_IOS_PUSH`，继续构建本地通知版本。

5. Development profile 使用 `development`。TestFlight／App Store／分发 profile 使用 `production`：重新以 `AXIS_IOS_PUSH=1 VITE_AXIS_APNS_ENVIRONMENT=production` 同步并构建。前端登记的 token 环境必须与最终签名 entitlement 一致，不能把沙箱 token 发给生产 APNs。
6. Xcode 选用实际团队和有效 profile，在真机安装新包。登录后在设置开启系统通知和远程通知；服务端自动绑定当前登录账号和设备 token。退出当前账号会撤销关联会话登记的推送设备。

APNs 通过 HTTP/2 连接 Apple 固定端点，ES256 token 缓存 45 分钟。生产没有新增测试账号或发送测试 Agent 指令；使用独立测试服务和测试安装包验证前台、后台、锁屏、App 非运行状态、权限拒绝以及点击通知导航。前台远程通知由应用内提示和通知入口承接，正在查看的会话不再显示提示，避免双重提醒。

## Android FCM

1. 新建或选择 Firebase 项目并注册 Android App，包名与 Capacitor `appId` 一致。按实际设备市场决定是否还需无 Google 服务设备的厂商推送方案。
2. 首次 `pnpm --filter @axis/mobile add:android`，将 Firebase 的 `google-services.json` 放到生成的 `apps/mobile/android/app/`。生成目录已经忽略，不提交服务账号私钥。
3. 服务端启用 Firebase Cloud Messaging API，生成具有发送权限的服务账号 JSON，放入 `data/notifications/`（0600），合并配置：

```json
{
  "fcm": {
    "serviceAccountFile": "firebase-service-account.json"
  }
}
```

4. 运行 `pnpm --filter @axis/mobile sync` 和 `pnpm --filter @axis/mobile open:android`。使用 Android Studio 构建、签名并安装。脚本补充通知和精确定时权限声明；用户仍需在系统设置允许相关权限。Android 省电模式和厂商系统可能延迟提醒，不以注册成功作为精确送达保证。
5. 服务端使用服务账号签名获取短期 OAuth token，走 FCM HTTP v1；过期、无效设备 token 停止投递。国内无 Google Play services 的设备不能依赖此通道，需另接厂商 SDK 和发送凭据。

## 桌面应用

Mac 使用现有 `pnpm build:desktop` / 原生发布脚本。Windows 在 Windows 构建机执行：

```bash
pnpm --filter @axis/desktop tauri build --config src-tauri/tauri.windows.conf.json
```

通知使用 Tauri notification 插件，菜单栏／托盘提供“打开 Axis”“通知中心”“退出 Axis”。关闭主窗口保留进程；显式退出结束接收。macOS 14+ 配置禁用 WebView 后台节流；更旧系统及 Windows 的计时和网络恢复仍应进行目标平台验收。系统睡眠、进程退出和断网期间不保证即时显示，恢复后通知中心保留服务端事件。

目前桌面通知插件不提供一致的点击 payload 路由，因此通过菜单栏／托盘“通知中心”定位到具体对象。桌面完全退出后的 APNs／Windows Push 原生激活不属于当前驻留方案；必须另做平台注册、签名和后台激活后才能承诺该能力。

## Web 与本地模式

浏览器通知需要安全上下文和用户授权。目前公网 HTTP IP 访问提供应用内通知中心，不能开启 Service Worker Web Push。原生安装包有自己的系统通知通道，不因业务 API 使用现有 HTTP 入口而自动失去原生通知能力。

本地模式将提醒记录、已读、偏好和展示回执保存在当前浏览器；不发送服务端 Agent 通知。登录后 Task 提醒配置随任务同步。任务改期／完成仅在其他设备同步后撤销其旧排期；离线旧设备可能仍提示旧内容。

## 维护与验收

- 设备 lease 为 90 天，登录 App 后重新登记刷新。推送重试为指数退避，最多 12 次，且受事件过期时间限制；权限被拒绝时不自动重复提示授权。
- 系统通知默认隐藏内容预览，通知中心仍显示业务标题和有限摘要。不要把密钥、完整终端输出作为通知内容。
- 移动端 Task 走本地排期，服务端不再发第二份 Task 远程横幅。Task 与习惯共同选择最早的最多 60 条 pending 请求，给其他通知留空间；打开 App 补齐远期计划。
- 无配置、无网络时通知中心和已登记本地提醒保持可用。APNs／FCM 请求接受不等于用户看到通知，系统专注模式可能隐藏或延迟显示。
- 完整 `data/` 备份包含推送凭据、设备 token 和通知数据库，沿用 RUNBOOK 的受限备份与回滚流程。通知业务 JSON 导出只包含 Task 提醒字段，不包含推送密钥和设备登记。
- 生产检查只读访问 `/healthz`、入口资源、通知／设置路由和 OpenAPI。账户隔离、发通知、测试 token 均在独立实例验证。
