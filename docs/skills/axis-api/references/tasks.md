# 工作空间定位、Task 与交付

## 用最少读取建立上下文

这里的工作空间首先指账号中的项目／任务树；执行 Workspace 是另一类资源。

1. `GET /api/v1/context?limit=100`：读取全局计数、分页根节点、创建规范。根节点是活动项目／顶层任务，不含完整正文；total 大于本页数量时按需翻页。
2. 已知目标 ID 就 `GET /api/v1/tasks/{id}/context`；项目 ID 也支持。返回目标完整正文、根到目标的 path、分页直接 children、资源链接及继承的 Workspace 绑定。
3. 只有名称时 `GET /api/v1/projects?q=...`、`GET /api/v1/tasks?q=...&projectId=...`。`parentId=<ID>` 只查直接子节点，`parentId=` 查顶层；projectId 包含全部后代。确认具体 ID 后读取上下文。不要因同名候选的列表顺序而选择第一条。
4. 向用户简洁描述已掌握的项目／路径、任务目标、关键截止时间和缺失信息；按需展开相关分支。概览不是完整导出，截断不等于不存在。

列表默认 100、最多 500，使用 offset/limit；任务与项目支持 q/status/includeDeleted。没有服务端日期范围筛选，按用户时区在必要分页结果中筛选。`status=doing` 是存储状态，不等于网页全部日期状态。习惯列表不支持 q。标签只接受已有 ID，当前没有标签字典写入端点。

## 在正确的位置创建

位置依据依次是用户指定的节点 ID／链接、明确父路径、当前绑定任务及用户的“在此下新增”意图。当前聊天所谈项目不自动等于顶层 parentId；本地 Git 路径也不是 Axis Task ID。已有任务优先复用，创建之前检查目标父节点下是否已有本次工作。

- 项目根：`POST /projects`。不要把项目再复制成普通 TODO。
- TODO：`POST /tasks`，显式 `kind: "todo"`、`parentId`、`priority`、`dueAt`。parentId 为已核实的项目、分组文本节点或 TODO；顶层明确传 null。
- 文档／分组：`POST /tasks`，`kind: "node"`，有标题、正文、标签，可包含子节点；不要求优先级／日期。不能为了绕过 TODO 规范把待办伪装成文档。

TODO 的 priority 必须为 1–10 的整数（10 最高）；dueAt 必须为明确 UTC epoch **毫秒**。startAt 可选且不能晚于 dueAt。先按用户明确的时区解释自然语言，缺少必要信息时询问，不虚构日期、优先级。记录用户已提供的通用排期约定后可重复使用，不逐次重复确认。

```json
{"title":"实现导出","kind":"todo","parentId":"已核实的父节点ID","status":"todo","priority":7,"dueAt":1796205600000,"notes":"目标、范围、验收条件"}
```

示例 dueAt 是 2026-12-02 18:00 Asia/Shanghai，仅作格式演示，不能当成默认值。用户要求待办显式 todo，收集箱用 inbox；省略时顶层 TODO 默认 inbox，有父节点默认 todo。新建不能用 done/archived；文本节点转换成 TODO 也需明确 priority/dueAt。

## 修改与版本

先 GET 单对象，PATCH 只传变动字段并原样带 `If-Match: <ETag>`。业务写入带唯一 `Idempotency-Key`；同次重试保留方法、路径、键和原始 JSON。移动前核对新父路径和已有子树，父子关系不代表依赖。

正文可通过 `/tasks/{id}/description`、`/projects/{id}/description` 读取，再 PATCH `{expectedRevisionId,notes}`。409 时重新读取并合并，不能仅换版本号覆盖别人。GET `/revisions` 每页 50，`/revisions/{revisionId}` 读取某版；POST `/revisions/{revisionId}/restore` 携带当前 expectedRevisionId。恢复生成新版本而不删历史。这些 CAS 接口没有业务幂等回放，网络失败先读取核对。

不写 id、ownerId、createdAt、updatedAt、completedAt。项目状态只有 todo/archived。明确清除排期时同时传 startAt:null、dueAt:null；已有历史任务不因本次规则被自动改排期。

## 完成／结束 TODO

用户明确要求完成或结束时，先准备真实交付文档：结果／结论、关键决策、验证及证据、产物链接、遗留问题和接续事项。没有执行的验证标为未执行。提前结束写明原因，不伪造完成。

1. GET `/api/v1/tasks/{id}` 读取最新内容和 ETag。
2. POST `/api/v1/tasks/{id}/close`，带准确 If-Match（不能用 *）和 Idempotency-Key：

```json
{"status":"done","summary":"导出已实现，隔离实例回归通过","document":{"title":"导出交付记录","notes":"## 结果\n…\n## 关键决策\n…\n## 验证\n实际命令、结果与证据\n## 产物\n真实链接\n## 遗留事项\n无／具体事项"}}
```

`done` 为完成，`archived` 为结束归档。响应含 data.task、data.document 和 change。文档作为 TODO 的子文本节点保存；工单追加摘要和文档链接，文档回链来源工单；这三项同事务提交。412 重读合并，已结束返回 409；成功后的幂等重放不会再生成一篇文档。

直接 PATCH TODO 为 done/archived 会返回 409。此约束适用于 Agent REST 写入；网页手动操作和历史数据兼容保留。文档不会自动停止 Agent 或删除工作目录。报告回调会自动创建本轮交付文档但保留 Task 状态；若后续完成整个 Task，用 close 文档汇总各轮结论并引用已有文档。

兼容旧客户端的 P0/P1/P2/P3，显示和排序对应 10/7/4/1；新写入使用数字。数字优先级与 important/urgent 独立，修改优先级不移动四象限。
