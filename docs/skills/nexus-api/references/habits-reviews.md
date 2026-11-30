# 习惯、复盘、删除与恢复

### 习惯与打卡

- 名称字段是 `name`；每日两次使用 `targetPerDay: 2`，每日频率用 `cadence: {"type": "daily"}`。周频率、间隔和自定义频率的字段先查 OpenAPI。
- 多次提醒用 `reminderTimes`（不重复的本地 `HH:mm` 数组，最多 24 项），同时按意图设置 `reminderEnabled`。与旧字段 `reminderAt` 不可同时提交；`reminderTimes: []` 清空时间，`reminderEnabled: false` 关闭提醒。
- 为已存在的习惯设置早晚两次目标和提醒，可以 PATCH `{"targetPerDay":2,"reminderEnabled":true,"reminderTimes":["08:00","20:00"]}`，不重建习惯、不改写历史打卡。
- 打卡 POST `/habits/{id}/check-ins`，显式给出调用方本地日期 `date: "YYYY-MM-DD"` 和 `delta: 1`；撤销用负数。用户说「今天已完成一次」时先查询当天累计数，区分这是补记状态还是再增加一次。
- 单次增减的绝对值不能超过 `min(每日目标 × 3, 10000)`。请求超时后必须复用同一幂等键，不能重复增加。修改提醒配置不代表应用关闭后一定有后台推送。

### 日报与周报

- ID 是 `daily_YYYY-MM-DD` 或 `weekly_YYYY-MM-DD`，日期为用户本地周期首日；周报按用户的周起始日确定周期，未配置时默认周一。读取旧复盘再修改，不重建已有记录。
- PUT 创建或更新草稿；PATCH 只修改已有草稿。正文为 `highlights`（实际推进）、`plan`（推进计划）、`friction`（阻力）、`resolution`（解决办法）、`nextSteps`（下一步）。保留用户原文，不把尚未发生的计划写成已完成事实。
- 用户只要求写计划或草稿时保持未完成。只有要求完成／提交复盘时，POST `/reviews/{id}/complete`，传明确的 IANA 时区，例如 `{"timeZone":"Asia/Shanghai"}`；不能默认用服务器 UTC 统计本地一天。
- 修改已完成复盘的正文会恢复为草稿。完成操作生成任务与专注汇总快照；不要伪造 `facts` 或 `completedAt`。

### 删除与恢复

任务／项目 DELETE 会软删除整棵后代子树，习惯 DELETE 保留打卡历史；恢复用对应的 `/restore`。复盘 DELETE 会永久删除该复盘的正文与汇总快照，没有回收站。

若用户没有明确授权受影响的子树／批量范围或复盘永久删除，先列出具体对象及影响并澄清；已明确授权的相同操作不再反复确认。恢复时核对对象身份及必要祖先，不能为绕过 404 重新创建同名对象。
