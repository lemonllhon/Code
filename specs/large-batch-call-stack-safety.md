# 大文件预览与长会话恢复的调用栈安全

## 问题及修复（2026-11-12）

首次排查时，本机日志与此前附带的远程日志中没有匹配该次用户报错的堆栈，因此当时不能断定用户那次异常的唯一触发点。源码回归已在以下真实入口稳定复现 `RangeError: Maximum call stack size exceeded`：

- `buildUnifiedDiff` 的新增、删除以及公共前后文通过 `push(...lines)` 传递整块文件。18 万行文本即可触发错误。
- `readRawToolCallFileSummaries` 将结构化 diff hunk 的所有行展开给 `push`，编辑工具结果会在渲染前失败。
- `insertAtDurableTurnBoundaries` 将某轮前缀、尾部及补充历史事件展开给 `push`，长会话在冷恢复合并阶段失败；`mergeColdConversationEvents` 真实调用链同样复现。

以上路径改为迭代追加，每次仅传一个元素。保留完整数据、事件顺序、对象引用及原文件新增/删除和上下文裁剪语义，不通过增大栈、裁掉历史或修改内存预算处理。数组字面量中的 spread 不会创建函数实参，不属于本次缺陷。

## 验证

新增 11 项回归，涵盖大文件新增、删除、公共前缀/后缀、有限上下文、结构化编辑结果、大批量前缀/尾部/补充历史、混合轮次顺序及完整冷恢复调用链。修复前 9 项明确以该 RangeError 失败。用例使用 18 万行/事件检查完整数量、首尾、顺序及源数据保持，并纳入 `test:remote-control`。

验证结果：`test:remote-control` 共 234 项，233 通过，1 项 POSIX 文件系统边界在 Windows 跳过；历史恢复、投影字节预算和订阅契约回归 29 项通过。根项目 `typecheck`、CLI `check`（27 个任务）、`verify:pre-push`（生成物一致性、lint、架构 0 违规）以及修改文件格式检查通过。未在用户报错的远程设备或安装版界面复测。

## 指定任务日志核对（2026-11-12）

随后提供的 Downloads 目录两份日志中，11 月 11 日文件没有目标任务或该错误；11 月 12 日文件匹配任务 `sess_01a1cd33-937d-7200-9c69-d2b06d52e3b7`，北京时间 09:01:10.291 至 09:13:00.615 共 9 次报错，均为 `lcode_protocol.v4.gateway_error`，`scope=v4.hydrate`、`phase=loadPersistedEvents`、`existingPublisherAtStart=true`、`liveSessionAtStart=true`、`persistedMessages=0`。该计数是调用方预载消息数量，不能解释为持久库没有历史。日志没有原始调用栈及该运行实例的修复 commit 信息。

新增两种 clientMode 的完整订阅回归，复用真实 `createV4HydrationHost.loadPersistedEvents`、cold merge 与 gateway，以在线 record、既有 publisher、未预载消息及 18 万条当前轮 text_delta 模拟上述状态。将边界合并函数换回 `430f3e55` 之前的版本时，两个用例均以 `insertAtDurableTurnBoundaries → mergeColdConversationEvents → loadPersistedEvents → performHydration` 的 RangeError 失败；恢复现有修复后均通过，完整保留事件，订阅建立，原 record 未更换，未创建新 App。用例已纳入 `test:remote-control`。

这证明 `430f3e55` 的服务端修复覆盖日志对应的加载失败链路；不等同于在用户原始数据库重放，也不能据此声称其远程设备已经部署新 Agent。未修改用户任务、数据库或远端运行中的进程。

本次核对验证：完整 `test:remote-control` 共 236 项，235 通过、1 项 Windows 下的 POSIX 检查跳过；CLI `check` 27 个任务成功；`verify:pre-push`、修改文件格式检查通过。修复提交 `430f3e55` 的提交时间为北京时间 2026-11-12 09:17:25，晚于日志中的最后一次故障，不能由这份日志推断更新后结果。
