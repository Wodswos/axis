# 操作反馈与重试

## 对用户的回执

每次操作只说明这五项中实际相关的内容：**结果、对象位置、变化、验证、待办**。一个操作通常 1–3 句；批量使用表格。链接用指南来源加响应的相对 url，必要时补 ID 消歧。时间用用户时区和明确日期，不输出整段 JSON 或整篇正文。

- 新建：`已创建「项目 / 模块 / Task」：P1，2026-12-02 18:00（Asia/Shanghai）截止。[打开工单]`。
- 修改：`已将「Task」截止时间从 12 月 2 日 18:00 调整为 12 月 3 日 18:00，优先级 P2 → P1。` 仅报告真实变化。
- 启动：`Workspace 已受理，当前 preparing；Agent 等待环境就绪。[打开工单]`。只有轮询返回 ready/running 才报告对应状态；ready 不证明模型调用成功。
- 交付：`已完成「Task」，交付文档已关联。[工单] · [文档]。验证：…；遗留：…`。绑定 Agent 的轮次报告只能称“已提交交付文档，等待验收”，不能称整个 TODO 已完成。
- 部分成功：明确已成功对象、失败对象、未执行对象、恢复入口；不回滚他人更新。查询无写入时标明“查询结果”，不编造 change。

## REST 回执

成功保留 `{data: ...}`，写入额外返回 `change`：

| 操作 | change 内容 |
| --- | --- |
| 业务 CRUD、close | operation、outcome=applied、changedCount、changes；包括级联变更、resource/id、action、路径和字段 before/after。长正文只给 characters/sha256，完整内容按需 GET。changedCount=0 是无变化。 |
| 正文修改／恢复 | operation、outcome=applied、taskId/url、前后 revisionId、标题与正文摘要。 |
| Workspace／Agent 创建及消息 | operation、outcome=accepted、resources（ID、Task、状态、实际目录／分支等已有字段）。它是持久化受理回执，继续 GET 核实运行结果；preview 为只读预览。 |
| 绑定 Agent 回调 | operation、outcome=applied、agentId/taskId；报告另含 documentId/documentUrl、taskCompleted=false。 |

Idempotency-Replayed=true 表示常规业务重放原始回执，不是再次修改。执行接口的 requestId 重试返回同一资源的当前状态，也不能称又创建了一次。HTTP 错误没有成功回执。多请求工作流没有整体事务；/close 和单次 report 的文档与工单回填是原子事务。

## 重试与停止条件

| 情况 | 处理 |
| --- | --- |
| `400/413/415` | 根据错误与 OpenAPI 修正字段、大小或 Content-Type；不原样循环发送 |
| `401` | 停止认证请求，说明 Token 缺失、失效或已撤销；不要输出 Token |
| `403` | 停止该写入；只读权限需由用户提供读写 Token，来源问题检查选定实例，不能绕过认证 |
| `404` | 核对资源类型、ID、删除状态和账号；不能推断对象属于其他账号 |
| `409` | 区分幂等键、账号、轮次状态与正文版本冲突；版本冲突需重读合并，其他冲突先核对原因，不靠更换键盲目重做 |
| `412` | 重新读取并比较并发修改，保留新内容；不能只换成最新 ETag 强行覆盖，有冲突时交给用户决定 |
| `429` | 按 `Retry-After` 等待；未提供时暂停约一分钟。常规业务每账号每分钟 240 次，正文／版本单独为 180 次；Agent 回调每 Agent 每分钟 240 次 |
| 网络错误／`5xx` | GET 可有限重试；支持幂等的写入复用同方法、路径、JSON 属性顺序和键。正文 CAS 与恢复先重读核对结果 |

自动重试最多两次，仍失败则停止并报告。常规业务幂等记录保留 24 小时，每账号最多 1000 条；超过窗口或无法确认键仍有效时，先查询核对结果，不能把重复写入当作新操作。Agent 的 requestId 记录随服务端数据保留。普通请求体最多 64 KiB；`/description` 请求体最多 512 KiB，正文最多 100000 字符。版本列表每页 50 项，使用 `offset` 翻页；恢复造成内容变化时生成新版本，不删除后续历史。不把大附件放进正文。
