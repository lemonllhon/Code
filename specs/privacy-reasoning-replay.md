# 隐私保护下的 reasoning 回放与作用域切换

日期：2026-10-31。对应本地隐私投影导致的 signed reasoning / unknown placeholder 失败；不修改供应商凭据、额度或路由策略。基础产品规则仍见 `provider-management-context-privacy-redesign.md`，保留该文件的并行改动。

## 所有者与边界

- 原 SessionStore / Runtime 保留原始消息与 provider metadata，是历史事实的唯一所有者。
- 原 ModelPrivacyOwner 唯一持有、加密保存并按 workspaceIdentity、remoteSessionId、session、分支、provider、策略隔离映射。未知占位符不能通过查其他作用域的映射来恢复。
- PrivacyEngine 只负责同作用域的纯内容投影；模型装饰器只构造发送副本与本地响应投影。沿用原 Runner、单次 POST、取消和重试预算，无额外模型调用、业务队列或数据库迁移。

## 输入与历史规则

1. 已知占位符是不可分割的原子。重新投影不能改写占位符内部，仍检查并脱敏周围的新敏感文本；跨过占位符的 redact 匹配只改写其明文部分。自定义 block 规则保持阻止语义。
2. 已发送前缀继续稳定。旧版本缓存若曾破坏输入中已知占位符的出现次数，应重新计算该投影，替换失效缓存而不重复计算其预算。普通历史前缀不能因后来识别到新值而反向改写。
3. user/system、文件、工具定义、当前输入与边界不明的消息遇到未知占位符均拒绝发送。仅允许下文 #41 限定的已完成历史在发送副本中移除失效原子。未知工具占位符仍拒绝执行。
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

## #41 冷恢复后回放缺少映射的历史

运行时根据投影来源识别当前轮用户输入，历史不包含该位置。按来源排除合成提醒、同轮插话和自动续写，不用最后一个 user 角色猜测。行内消费的引导、附件和审批反馈即使没有展示标记，也要保留同轮身份，不能推进界线。此标记不改变用户输入的展示、媒体预算和持久化。

在转录前验证真实界线和工具配对。普通调用、原生压缩和转录摘要共用此规则。摘要指令不充当本轮真实输入。压缩转录把工具结果改为 user，并可能丢掉空消息，因此必须随转录结果保留已验证消息的对应关系，不从文本前缀识别来源。仅对应的消息实例可按历史处理。该请求的局部标记不进入协议、存储或厂商请求。无可靠来源时仍按原严格语义处理。

```text
Core 识别本轮界线 → 校验历史工具配对 → 本次请求的索引与消息引用 → 当前作用域 PrivacyEngine
                                                       ├→ 原文阻止规则、已知映射和周围文字照常处理
                                                       └→ 仅发送副本替换历史缺失值 → 原模型一次请求
原模型返回工具参数 → 原严格校验 → 拒绝将缺失标记执行为参数
```

- 仅对界线前的 assistant 正文及已完结工具批次的参数值与结果文本生效。每批必须具备完整、连续的对应结果，按非空调用 ID 和工具名核对并拒绝重复或歧义匹配。未配对、跨界、当前轮以及键名中的未知令牌不可容错，不能通过改写键名合并字段。
- 压缩选区若将真实用户新轮留在保留区，摘要前缀中的已完成批次也可回放。未保留新轮时，摘要只能处理最后一条真实输入之前的历史。若消息被替换、顺序变化或指令来源不明，按严格模式处理。
- 仅将当前作用域中无法还原的完整长、短占位符替换成固定标记 `[LCODE_KNOWN_VALUE_UNAVAILABLE]`。不还原其他作用域，不查找旧原值，不改本地记录或签名，不为缺失标记注册映射。该标记沿用保留的工具参数类别，直接复制到工具输入时仍拒绝执行。
- 原文上的阻止规则仍生效，敏感字段和相邻文字照常脱敏。覆盖冷启动与切换供应商、流式与非流式、工具批次错配、键名冲突、有效令牌混排、原记录不变和派发次数。保持原持久化、重试和取消边界，无数据库迁移。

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
