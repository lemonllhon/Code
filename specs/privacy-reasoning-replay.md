# 隐私保护下的 reasoning 回放与作用域切换

日期：2026-10-31。对应本地隐私投影导致的 signed reasoning / unknown placeholder 失败；不修改供应商凭据、额度或路由策略。基础产品规则仍见 `provider-management-context-privacy-redesign.md`，保留该文件的并行改动。

## 所有者与边界

- 原 SessionStore / Runtime 保留原始消息与 provider metadata，是历史事实的唯一所有者。
- 原 ModelPrivacyOwner 唯一持有、加密保存并按 workspaceIdentity、remoteSessionId、session、分支、provider、策略隔离映射。未知占位符不能通过查其他作用域的映射来恢复。
- PrivacyEngine 只负责同作用域的纯内容投影；模型装饰器只构造发送副本与本地响应投影。沿用原 Runner、单次 POST、取消和重试预算，无额外模型调用、业务队列或数据库迁移。

## 输入与历史规则

1. 已知占位符是不可分割的原子。重新投影不能改写占位符内部，仍检查并脱敏周围的新敏感文本；跨过占位符的 redact 匹配只改写其明文部分。自定义 block 规则保持阻止语义。
2. 已发送前缀继续稳定。旧版本缓存若曾破坏输入中已知占位符的出现次数，应重新计算该投影，替换失效缓存而不重复计算其预算。普通历史前缀不能因后来识别到新值而反向改写。
3. user/system 正文、普通 assistant 正文、文件文本、工具参数及工具结果中的未知占位符仍拒绝发送。未知工具占位符仍拒绝执行。
4. 仅 assistant reasoning 允许安全的 portable 投影：普通、无签名 reasoning 按常规规则脱敏；签名、加密、redacted、item reference 或无法证明可改写的 provider metadata 视为不透明内容。
5. 不透明 reasoning 仅在同作用域可原样安全回放时保留，不能改正文或伪造/清空签名。如果正文需要脱敏，或历史 reasoning 含当前映射不认识的旧占位符，从发送副本移除该 reasoning block，保留其余正文、工具调用和工具结果。仅剩空内容且无工具调用的 assistant 消息可在发送副本中移除。
6. 该恢复不解密外国作用域、不修改原历史、不清空会话、不关闭隐私。原 Runner 的跨模型 metadata 兼容归一化继续生效。
7. 原生窗口的 privacyScope 门禁不改变；不能删除原生窗口标记来伪装成 portable 历史。

## 输出与流式顺序

普通 reasoning 与正文一样，在本地还原已知占位符后交给原 Runtime 保存。签名/加密 reasoning 的正文和 metadata 保持原始字节与事件；不能还原正文却保留原签名。

2026-11-16 增强的[有限恢复契约](privacy-enhancement-2026-11-16.md)允许已知 hash 的大小写、花括号和内侧水平空白变体；保留整词边界、未知工具 token 拒绝与外国作用域隔离。普通文本在正常 EOF 刷出有界尾部；异常或取消不补发。此容错不适用于不透明 reasoning。

流式 provider 的签名可能直到 reasoning_end 才出现。当前响应使用有界的事件转换缓冲，等待 reasoning 完整 metadata，再决定是否还原；期间交错的正文、工具与 reasoning 事件保持原顺序。每块使用独立还原器，支持跨 chunk 占位符、无 start 的 delta、空签名、多个交错块和重复使用的 block id。

缓冲按 UTF-8 编码不超过 8 MB，使用分段编码保存事件，不再用 provider 分片数量作为硬停止条件。真实 finish 可结束没有显式 end 的 reasoning；普通 EOF 下未完成块保持原样，不猜测签名。异常/取消丢弃未确认缓冲并关闭原迭代器，不在取消后补发事件。不能用计时器猜测签名完成。

## 接口与观察

PrivacyEngine 提供只读的占位符归属检查与无状态 preview，供不透明 reasoning 判断安全回放；preview 不注册映射、不改变前缀缓存或命中计数。

`ExecutionPolicyObservation` 增加可选非负整数 `portableReasoningBlocks`，仅记录此次投影移除的 reasoning 数量，零值可省略。复用现有 executionPolicy metadata / 用量观察入口，不携带原文、签名、占位符或映射身份。

```mermaid
sequenceDiagram
  participant R as 原 Runtime / 历史 owner
  participant P as 原 Privacy 装饰器
  participant O as 原 ModelPrivacyOwner
  participant M as 原 Runner / 模型
  R->>P: 原始历史 + 冻结的当前策略
  P->>O: 读取当前作用域映射
  P->>P: 已知占位符幂等；普通 reasoning 脱敏；不安全 reasoning 从副本移除
  P->>O: 原入口加密持久化映射
  P->>M: 一份发送副本 / 一次物理尝试
  M-->>P: 原始事件，签名可能迟到
  P->>P: 有界缓冲，按完整 metadata 决定还原，保持事件顺序
  P-->>R: 普通结果已还原；不透明块原样；安全计数
  Note over R,M: Desktop continuous 与手机 replayable 继续使用同一 owner 与事件序列
```

## 回归与验收

先复现并补失败测试，再实现：已知占位符再投影/周围新值/旧缓存/预算、无签名及空签名 reasoning、签名与加密块不变、旧 reasoning 跨 provider/策略/冷恢复自动 portable、普通未知输入和工具调用仍拒绝、工具轮次和源历史不变。

覆盖 generate 与 stream、逐字符切分、晚到签名、交错块、finish/EOF/错误/取消、缓冲超限与关闭原迭代器；实际生产 App/Runner 的协议调用回归。执行根 typecheck/lint、完整 CLI typecheck/lint、格式与 changed 架构检查。如实记录限制，不把本地夹具结果写成真实供应商在线验证。本轮按用户要求单独提交修复。

## 本轮验证记录

- `privacy-engine.test.ts`、`privacy-model.test.ts`、`privacy-replay.test.ts`、`privacy-reasoning-stream.test.ts`：43/43 通过。新增失败用例先执行，确认旧实现会重复脱敏、拒绝 unsigned reasoning，并在跨作用域回放时失败。
- `privacy-replay-wire.test.ts`：4/4 通过；真实 App / Runner / SDK 对本地 HTTP 夹具，覆盖 Chat Completions 与 Anthropic 的流式、非流式首次回复、同供应商续轮和切换到 OAuth 供应商后续轮。每个场景 3 轮恰好 3 次模型 POST，签名原样回放，敏感明文不出现在请求中。
- `global-execution-policy.integration.test.ts`：6/6 通过；包含 50 种供应商身份、25 种 OAuth 身份与三种协议的原策略矩阵，以及压缩和辅助调用场景。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check` 通过；完整 CLI `typecheck` 27/27、`lint` 14/14 通过。CLI Lint 仍有原有 `background-compact-durable.integration.test.ts:212` 的 1 条 optional chaining 警告，本轮未修改该文件。
- `pnpm architecture:check --changed`：baseline 0 / new 0；涉及 `lcode-cli`、`shared` 和共享 schema 生成的 OAuth worker，无新增状态所有者、跨层边或交付链路。
- Worker 已重新生成；`scripts/desktop-agent-sync.test.mjs` 7/7 通过，release notices 输入校验通过。Worker SHA-256：`e1332db327420f4ddf44c452ffb9fbd43dd58ce0177482e23a9d03fc6e72e813`。
- 核心实现净增 243 行（两个原 privacy 文件、新 reasoning helper、共享观察 schema 的可选字段）；不含测试、夹具、spec、生成文件及已有并行改动。新增生产源文件 142 行，原有两个生产源文件仍少于 400 行。

本轮未修改用户数据库、凭据或原历史，未进行真实供应商账号线上调用，也未打包、发布或推送。以上协议验收基于生产执行链路和本地合成响应；运行中的桌面程序需要重新构建并重启才能加载源码修复。
