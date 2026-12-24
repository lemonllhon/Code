# 脱敏增强：字段语义、完整秘密、恢复与媒体门禁

2026-11-16，用户授权实施[专项评估](upstream-absorption-2026-11-16-privacy-review.md)的成熟项 R01–R06；明确选择探索项保留记录。R07 跨策略前缀迁移、R10 本地 NER/性能探索、R11 新个人分类与伪同形密钥不进入本次实现。R08 已有能力保留，R09 网关架构不采用。

## 产品规则与唯一所有者

1. 继续使用全局脱敏总开关与供应商分组覆盖。默认值兼容；不新增模型请求、外发服务、数据库或 Host 状态。设置由原 SettingService 写队列保存，执行边界冻结；ModelPrivacyOwner 按 workspaceIdentity、remoteSessionId、session、分支、provider、有效策略隔离并加密持久化。
2. 共享 PrivacyEngine 负责内容投影与恢复；共享 privacy-rules 是 UI 本地预览和执行的唯一检测规则。业务工具参数按字段语义检测，结构 ID、工具名、schema、真正认证头和不透明 reasoning 保持其协议语义。字段上下文必须参与前缀缓存 key，防止同值先以普通文本出现后绕过秘密字段检查。原历史保持不变。
3. secrets 覆盖明确密钥前缀（含 Cloudflare）、文本中的认证头、AWS/访问/私有 key、passphrase、连接串（含 Redis 空用户名）、引号内完整值（空格和转义不截断）。凭据名与代码引用、版本、时间、路径、空字段后的下一赋值分别识别。秘密值明确标注时仍保护；allow 仅放行用户显式允许的完整值，自定义 block 不被绕过。
4. phones 检测大陆手机号，保留字母/数字/下划线包围的 ID 和非电话字段中的裸 11 位数字；明确电话字段与 +86 前缀仍保护。公开视频 ID/URL、hash、版本、文件引用是反例，不能设全局 URL 豁免。
5. 钱包识别随 secrets 生效：有上下文的 EVM 私钥、WIF/BIP32 校验、Solana seed-public 关系（base58/64字节数组）、NEAR/Sui/Aptos/Stellar/Nostr/age/Zcash 私有格式、带提示词且符合 BIP39 英文词表的助记词。裸哈希/公钥/交易签名不因长度相似被遮蔽。校验使用浏览器兼容的公开密码库，不手写椭圆曲线或安全原语。按固定来源登记适配与词表许可。
6. 同作用域已知占位符允许有限输出变体：大小写变化、外围花括号省略/缺失、括号内空格；hash 必须精确（大小写归一后），变体的整词边界必须成立。引擎原样签发的完整占位符仍为协议原子，可嵌入原文本并无损恢复。未知或畸形 LCODE token 在工具输入中仍拒绝；外国 scope 不可恢复。正文与普通 reasoning 可恢复，签名 reasoning 原字节不改。流式转换有界、逐分割点稳定，结束/EOF不丢尾，错误/取消不补发。
7. 新增 privacy.media 可选枚举 `allow | block | guide`，默认 `allow` 保留已有多模态能力；设置 UI 明示文本脱敏不检查图片内容。仅全局脱敏开启时执行此策略。block 在任何派发之前拒绝含不可文字脱敏媒体/资源引用或文本伪装编码 blob 的请求。guide 把结构化媒体改为固定类别的纯文本提示，指引使用现有本地提取工具，不自动执行、不重新派发、不假装已 OCR；编码 blob 仍拒绝。提取文本的 file 块剥离 dataUrl/uri/source/name，仅投影其 text。未知 MIME 使用固定 unknown 类，不复制不可信元数据。没有隐含“本地供应商”豁免；需允许原媒体的供应商显式覆盖为 allow。
8. 门禁只检查 provider-visible 内容，签名/密文仅在原 reasoning block 内保持豁免；同名工具参数不豁免。文本/业务值的 data URI、长 base64/hex、PDF/ZIP magic 均检查；总节点/深度/字符有界，超限拒绝，不能超时放行。预览仍纯文本、无网络 IO。guide 保留原消息与工具调用/结果配对，只变发送副本。

## 接口、顺序与兼容

`privacyPolicySchema` 扩可选 media；旧字段省略有效，默认解析兼容。新字段通过原 preferences/共享 schema 到执行 App，无额外协议命令。引擎增加可选业务字段上下文；恢复文件旧 snapshot 可读取。工具结果若序列化为 JSON 文本，仅在 tool role 的合法业务 JSON 中投影值，不能把协议结构误认业务秘密；普通文本用共享检测。

结构化 Solana 64 字节数组用独立 WALLETARRAY 占位符保存类型；完整已知占位符回到工具参数时恢复原数字数组，普通字符串中展示的数组仍保持字符串。映射沿原 value 表存储，无新状态 owner 或数据库字段。

```mermaid
sequenceDiagram
  participant S as 原 Settings
  participant R as Runtime / 原历史
  participant P as Privacy 投影
  participant O as ModelPrivacyOwner
  participant M as Runner / 模型
  S-->>P: 冻结有效策略（media 默认 allow）
  R->>P: 原历史与 scope
  P->>P: 有界媒体门禁 / guide 副本
  P->>O: 同 scope 读取映射
  P->>P: 业务字段 + 共享规则脱敏
  P->>O: 加密映射先持久化，取消检查
  P->>M: 原 admission 的一次物理请求
  M-->>P: 原事件序列、可能晚到的签名
  P-->>R: 已知变体还原；未知工具 token 拒绝；签名块原样
  Note over R,M: Desktop continuous / 手机 replayable 使用同一个 owner 与事件事实；无 relay 业务状态
```

接口失效、门禁超限、映射持久化失败或显式 block 都在派发前失败。取消与 stale run 校验沿原入口，不修改 owner/lease。共享 schema/依赖变化后重建 Worker 和许可产物；不升级无关 vendor pin。

旧加密快照的 token 映射仍可恢复，但旧发送前缀不能绕过增强后的检测：缓存输出若仍有当前规则可识别且不属于已知占位符的秘密，重新投影原文并替换该前缀；安全的旧前缀保持稳定。这是同策略升级后的重新检查，不跨策略迁移映射。

## 工具参数中的项目标识符（#8–11）

- 脱敏开启后，工具参数中的 `$LCODE_PROJECT_DIR`、`${LCODE_PLUGIN_ROOT}`、`process.env.LCODE_APP_VERSION` 和 `my_lcode_config` 等普通标识符保留原文。单独出现项目环境变量前缀不足以认定有占位符。已知映射恢复一次，恢复出的字面量不再扫描。
- 代码对象键、解构赋值和嵌套环境变量展开会在普通变量附近出现花括号，例如 `const { LCODE_PROJECT_DIR } = process.env`、`env: {LCODE_PLUGIN_ROOT: dir}` 和 `echo ${value:-${LCODE_PROJECT_DIR}}`。仅对这些普通标识符区分语法括号，双左花括号、缺失左侧的双右花括号残片仍需检查。任何语法上下文都不能跳过签发类别、摘要和视觉令牌检查，也不能豁免同一个参数里的其他内容。
- `PrivacyEngine` 继续按当前作用域还原完整占位符及合法变体。带占位符花括号的残片、裸露的已签发类别前缀加下划线、类似摘要的未知类别以及不满足词边界的令牌仍拒绝进入工具。图片令牌沿用原有形似消歧规则。不得跨作用域取值、猜测、自动重发或降级明文。
- `withModelPrivacy` 继续在非流式工具调用及工具结果的入参、流式最终 `tool_call` 都执行严格校验。流式参数片段只供展示。拒绝时不交付可执行参数，也不假定其他工具或远端操作已回滚。存储格式、协议及桌面和手机的交付方式保持不变。
- 无法还原时适配器给出 `unknown_privacy_placeholder`，区分请求投影 `request_input` 与模型返回工具参数 `tool_input`。提示移除复制的占位符或让模型根据原始来源重新构造参数，不包含令牌、原值、参数或工作区信息。
- 回归覆盖零脱敏命中、普通变量与合法令牌混排、截断/改写/未知/其他作用域的令牌、前后段检查，以及两类模型接口的成功、拒绝和安全提示。

## 工具参数恢复失败的隔离（#35）

对本地尚未执行的调用，仅捕获严格还原时的 `UnknownPrivacyPlaceholderError(tool_input)`。丢弃整份参数，保留原调用 ID 和工具名，走[工具输入校验反馈](tool-input-validation-feedback.md)的普通失败回执。流式开始或最终调用标注供应商已执行、非流式同 ID 已有工具结果时，无法证明未执行，继续中止。请求侧未知令牌、预算超限、策略阻断和持久化错误同样不走此恢复路径。

```text
适配器严格还原 → 本地未执行且还原失败 → 空参数与安全错误码
  → 执行器或记忆循环拒绝 → 原 ID 的错误回执 → 模型按原始来源重新构造该调用
  → 新调用重新校验、审批和执行
```

三种执行模式（非流式、流结束执行、流中只读执行）均须保留同批成功调用，错误回执不携带占位符、原值和部分已恢复的参数。不重放整轮，不额外发起模型重试，不把错误当作流中断。记忆提取同样禁止将占位空对象送给工具。

## 先行回归与验收

- 共享规则与引擎：覆盖评估探针全部漏扫/误扫、完整引号和转义、空字段、JSON/数组业务上下文、allow/block、幂等和冷恢复。钱包每一类有生成的合成有效值及无效 checksum/公钥/hash/签名反例。
- 恢复：精确与变体的所有切分位置、JSON 转义、多个交错文本/工具块、前后标点、邻接长标识符、未知/畸形/外国 scope、signed reasoning、finish/EOF/错误/取消。
- 媒体：默认 allow、block 零派发、guide 固定提示与无原字节、PDF 空/非空提取文本、image/video/resource_link、伪装 blob、深度/节点/字符预算、schema 旧省略/非法值、原历史不变、工具配对。
- 真实 App/Runner/SDK 的本地 HTTP：generate/stream 和当前三种支持协议，秘密在 wire 缺席、授权头原样、后续工具轮次和精确 POST 数。扩展原全局策略 API/OAuth 矩阵，媒体策略 preferences schema 与远端通路回归。
- 生产设置浏览器 E2E：全局/供应商覆盖、保存/刷新、键盘、中文/英文、桌面/320px、主题，查看截图。本地预览没有服务调用。
- 必须执行根与完整 CLI typecheck/lint、格式、changed 架构、Worker/许可/交付输入校验。真实账号线上调用和安装包发布不在本次授权要求内，结果如实单列。
