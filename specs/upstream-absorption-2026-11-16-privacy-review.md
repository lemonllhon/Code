# 上游吸收轮次：2026-11-16 / 脱敏评估与成熟项实施

## 任务与基线

最初结论：有值得实施的新一轮增强，优先修复字段语义丢失、文本秘密漏扫与代码误脱敏，再考虑恢复容错和可选媒体外发门禁。以下保留分析阶段的证据与建议；该阶段已独立提交为 `4567903d`。用户随后授权“全部实现”，并确认“先完成成熟项，探索项保留记录”；R01–R06 的最终实施与验证见文末“实施续轮”，以续轮处置覆盖原建议状态。

- zcode-full：分支 `L-GO`，起始 HEAD `c200fb3dd9975a950564271dfd4b1bac274aed55`；工作区与暂存区干净。freshness 通过，origin/main ahead 2 / behind 0。
- `mise.toml` 要求 Node 24.21.0 / pnpm 10.34.6。默认终端 Node 是 24.14.1；本轮运行探针与检查时显式使用已安装的 24.21.0，pnpm 10.34.6。
- 使用[上游吸收技能](../.agents/skills/upstream-absorption/SKILL.md)、[执行标准](../.agents/skills/upstream-absorption/references/standard.md)与轮次模板。

| 上游    | 上次审阅点                                 | 当前采用点                                                     | 拉取前检出 HEAD          | 本轮远端目标                               | fetch / 检出结果                                                  |
| ------- | ------------------------------------------ | -------------------------------------------------------------- | ------------------------ | ------------------------------------------ | ----------------------------------------------------------------- |
| Magpie  | `3b643f3978b209dfba3022fb74ef656962fea5d6` | 隐私是本地原生实现，无统一上游 package pin；当前本地提交见下文 | 同上次审阅点，main，干净 | `023a5637350bfc21020d486c7703fc2a23be366e` | fetch 成功，新增 6 commits / 46 paths；仅更新远端引用，未快进检出 |
| plugins | `b35d4b35b2446bd929896ddeb58f3cb299e9e2d1` | 16 个 vendor 包各自固定来源，见下表                            | 同上次审阅点，main，干净 | `d7265c17e413d1fc7ea71f3954bd2ba196333774` | fetch 成功，新增 4 commits / 16 paths；未快进检出                 |

最新 Magpie 6 个提交涉及请求存档 S3 容量、Qianfan 登录、远端 mTLS、Windows 窗口/安装和路由布局，没有改动 `internal/redact`、`internal/masking`、`internal/maskrec`、`internal/pii`。privacy 文档仅补 S3 存档上限。最新 plugins 4 个提交属于 agy-cli、CodeArts、ZCode 登录；privacy-gate/history-trim 无变化。因此本轮收益主要来自**此前审阅但未吸收的能力及本地实现缺口**，不能写成最新 6 个提交新增了脱敏算法。

针对遗留项，复核 Magpie `8935abcf5482868a58212a1b416b8088aef2b2d5..023a5637350bfc21020d486c7703fc2a23be366e` 的 redact/masking/maskrec/相关 gateway 与 pii 变化，以及 plugins `f379bf907cc2226b9b04bfc1e33482fd64a0e619..d7265c17e413d1fc7ea71f3954bd2ba196333774` 中 privacy-gate/history-trim 的相关实现和测试。`8935abcf` 是前轮审阅基线，**不是隐私实现的统一采用 pin**。其他领域只核对新增路径和主题，不声称完成新一轮全量 OAuth 吸收。

### 当前实际采用点

隐私实现来自本地 `810f4fb6`（全局策略）、`ddbd721d`（reasoning 完整性与 portable 回放）、`377449e9`（稀疏前缀与有界流）。现有行为契约见[全局供应商与隐私策略](provider-management-context-privacy-redesign.md)、[reasoning 回放](privacy-reasoning-replay.md)、[请求隐私观察](provider-request-privacy-observations.md)。本轮以源码为准，不把历史 spec 中的旧阶段描述视为现状。

以下按当前 [vendor manifest](../packages/provider-node/src/provider-auth/vendor/manifest.json) 核对，全部保持不变。其余原生供应商没有因本轮分析发生采用点变化。

| 包          | 当前版本 | 当前 revision                              |
| ----------- | -------- | ------------------------------------------ |
| cline       | 0.1.15   | `b35d4b35`                                 |
| commandcode | 0.1.24   | `b35d4b35`                                 |
| cursor      | 0.2.48   | `b35d4b35`                                 |
| devin       | 0.1.44   | `b35d4b35`                                 |
| factory     | 0.1.47   | `b35d4b35`                                 |
| grok        | 0.2.7    | `b35d4b35`                                 |
| kiro        | 0.1.40   | `b35d4b35`                                 |
| minimax     | 0.2.9    | `b35d4b35`                                 |
| mimo        | 0.1.10   | `f379bf907cc2226b9b04bfc1e33482fd64a0e619` |
| qoder       | 0.2.68   | `b35d4b35`                                 |
| trae        | 0.2.38   | `b35d4b35`                                 |
| workbuddy   | 0.2.35   | `b35d4b35`                                 |
| zcode       | 0.1.66   | `b35d4b35`                                 |
| zed         | 0.1.19   | `b35d4b35`                                 |
| zen-free    | 0.1.27   | `b35d4b35`                                 |
| dumate      | 0.3.0    | `1d950b324b971fa162183d8114ce38a9ea411559` |

表内 `b35d4b35` 均为 `b35d4b35b2446bd929896ddeb58f3cb299e9e2d1`。顶层 manifest revision 不代表上述逐包来源。privacy-gate 0.4.1 未作为运行时包采用。

## 本地源码与运行时证据

本轮使用纯合成值，未读用户会话、调用线上供应商或发送真实秘密。共执行 26 个诊断探针；它们是分析证据，不是已提交的新回归测试，也不是修复通过的证明。

| 位置 / 探针                                                                            | 实际结果                                                     | 已确认原因 / 范围                                                                                           |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 历史工具参数 `{api_key: value, password: value, nested: {token: value}}`               | 三个无显著格式的合成值全部原样交给下层模型；tool ID 配对保持 | `privacy-model.ts` 的 `strings()` 只递归值，不把字段名传给引擎；`findPrivacyMatches()` 无法识别孤立的通用值 |
| 裸 `cfut_…`、`X-Auth-Key: …`                                                           | 未替换                                                       | 当前内置规则无这些格式；对照 `CLOUDFLARE_API_TOKEN=…` 可以替换，不能笼统说所有 Cloudflare 都漏扫            |
| 文本中的 `Authorization: Bearer …`、`AWS_SECRET_ACCESS_KEY=…`                          | 未替换                                                       | 认证头文本形态与 secret/access-key 字段名不在现有匹配范围；不涉及改写真正的 HTTP 认证头                     |
| JSON `privateKey`、`passphrase`；命令 `--private-key 0x…`；带提示词的 BIP39 示例助记词 | 未替换                                                       | 没有相应字段、命令上下文与钱包识别机制；没有用真实钱包材料                                                  |
| `redis://:fixtureRedisPass123@cache.example.test:6379`                                 | 未替换                                                       | URL 密码正则要求非空用户名                                                                                  |
| `password="fixture alpha beta"`                                                        | 只替换 `fixture`，`alpha beta` 仍保留；本地可 round-trip     | 规则用空白终止取值，不能用“原完整串消失”作为完整脱敏断言                                                    |
| `access_token = get_access_token_v2`                                                   | 误替换右侧代码符号                                           | 通用字段正则不区分代码引用与真实秘密                                                                        |
| `UI_PASSWORD= UI_ADDR=127.0.0.1:39117`                                                 | 误吞下一字段                                                 | 空值后允许空白，未检查下一段是另一个赋值                                                                    |
| 开启 phones 后，`order_id=13800000000`、`9f13800000000abc`                             | 都被误替换；`phone=13800000000` 正常替换                     | 仅检查相邻数字，不辨字段语义、字母或哈希边界                                                                |
| 密钥路径、token 过期时间、SHA256、YouTube URL 对照                                     | 当前探针保持原样                                             | 扩规则时应保持；不能照搬模型误报场景认定本地也有同样误报                                                    |
| 当前精确占位符                                                                         | 能还原                                                       | 当前已具备，不重做                                                                                          |
| 同一占位符去花括号、加内侧空格或改小写                                                 | 均不能还原                                                   | `PrivacyEngine.restore()` 只识别精确 TOKEN 语法；尚未证明真实用户请求的发生频率                             |
| 同时带文本秘密、image 和 PDF dataUrl 的请求                                            | 文本秘密替换；两段媒体 dataUrl 保持原样交给下层模型          | 符合现有“结构字段不盲改”的契约，说明文本脱敏不等于媒体防外发；仅测装饰器边界，未声称抓到线上泄漏            |

核心代码：[规则](../packages/shared/src/privacy-rules.ts)、[发送投影](../apps/lcode-cli/packages/adapters/src/model/privacy-model.ts)、[引擎与还原](../apps/lcode-cli/packages/adapters/src/model/privacy-engine.ts)、[加密映射 owner](../apps/lcode-cli/packages/adapters/src/model/privacy-owner.ts)。日志中的 `runner-debug-redaction.ts` 是另一条落盘边界，不能用其媒体日志遮蔽能力替代外发门禁。

关键复现可从根目录用 Node 24.21.0 执行以下 PowerShell；数据均为合成，不进行模型网络调用：

```powershell
@'
import { resolveProviderExecutionPolicy } from './packages/shared/src/provider-execution-policy.ts';
import { PrivacyEngine } from './apps/lcode-cli/packages/adapters/src/model/privacy-engine.ts';
import { ModelPrivacyOwner } from './apps/lcode-cli/packages/adapters/src/model/privacy-owner.ts';
import { withModelPrivacy } from './apps/lcode-cli/packages/adapters/src/model/privacy-model.ts';
const policy = resolveProviderExecutionPolicy();
for (const text of [
  'Authorization: Bearer fixtureBearer1234567890',
  'redis://:fixtureRedisPass123@cache.example.test:6379',
  'password="fixture alpha beta"',
  'access_token = get_access_token_v2',
  'UI_PASSWORD= UI_ADDR=127.0.0.1:39117',
]) {
  console.log(new PrivacyEngine(policy.privacy, '01'.repeat(32)).mask(text));
}
let captured;
const raw = 'fixtureCredentialA7b2c9d4';
const wrapped = withModelPrivacy({
  providerId: 'fixture', modelId: 'fixture',
  generateText: async (r) => { captured = r; return {text: 'ok', finishReason: 'stop'}; },
}, {
  owner: new ModelPrivacyOwner({}, async () => { throw Error('unused fixture cipher'); }),
  scope: () => ({lifetime: 'request', requestId: 'probe', sessionId: 'probe', workspaceIdentity: 'fixture:probe'}),
  policy: () => policy,
});
await wrapped.generateText({messages: [{role: 'assistant', content: '', toolCalls: [
  {id: 'fixture-call', name: 'fixture-tool', input: {api_key: raw, password: raw, nested: {token: raw}}},
]}]});
console.log(captured.messages[0].toolCalls[0].input);
'@ | node --import tsx --input-type=module
```

## 完整审阅与候选处置

来源路径均相对于相邻 Magpie/plugins 检出；上述固定目标的相关文件与当前检出内容相同。以下同时包含增量遗留和既有机制复核，不把老能力包装成新提交。

| ID / 优先级          | 来源 commit / 文件与行为                                                                                                          | LCode 落点、收益与验收                                                                                                                                                       | 本轮处置 / 兼容边界                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 / P0             | Magpie `internal/redact/json.go` 的 `namedSecret` / `MaskJSON`；工具参数和结构化结果按字段名判秘密，协议自身字段保持结构语义      | 原 `privacy-model.ts` 的业务值遍历 + PrivacyEngine；api_key/password/token 的通用值应替换并冷恢复，工具 ID/schema/签名不改；真实 Runner wire 断言原值缺席与工具配对          | 建议下一轮首批；已复现缺口。只在业务数据位置传字段语义，不按任意同名协议字段全局改写                                                                            |
| R02 / P0             | `ab98228cc` Cloudflare；`redact.go` / `url_password_test.go` / `fieldvalue.go` 的文本凭据与字段边界                               | 原共享 `privacy-rules.ts`；覆盖新格式、Authorization 文本、AWS secret、Redis 空用户名、带空格/转义的完整密码；正反例都经 UI 预览与 engine 验收                               | 建议与 R01 同批。保持真正 HTTP 授权头、原文历史、开关和 allow 语义；不依赖添加一串供应商专用兜底                                                                |
| R03 / P1             | `5673eab0b`：`crypto.go` / `crypto_test.go` / BIP39 字表；有提示词的私钥/助记词和校验可证明的钱包格式                             | 仍归共享识别规则；有明确提示词或可靠校验才判秘密；WIF/BIP32 校验、Solana 秘公钥关系等不能只复制长串正则；哈希、交易签名、公钥保持原样                                        | 建议分小批吸收；交易所 passphrase 等普通字段可纳入 R02。字表或代码复制须登记原许可/归属；本轮未引入依赖                                                         |
| R04 / P1             | `fieldvalue.go`、`nextfield_test.go`、`phone.go`；`fc896a9f6` 补公开视频 ID 模型误报保护                                          | 同一共享匹配 owner；空字段不吞下一字段、代码符号不当秘密、订单 ID/哈希不当电话；真实 secret 标注仍优先保护                                                                   | 建议与 R01/R02 一起做正反例回归，防止扩规则扩大误伤。BV/YouTube 当前对照正常，只保留回归，不加全局 URL 豁免                                                     |
| R05 / P1             | `restore_test.go` / `writer.go`：模型改变花括号、空格、大小写后，已知映射仍可还原                                                 | 原 PrivacyEngine / PrivacyTextRestorer；同作用域已知 token 的有限语法容错、逐切分点、JSON 转义、长串边界、未知工具 token 拒绝                                                | 建议第二批；不推测相似 hash，不查其他 scope。未知/畸形 token 必须仍不能进入工具执行；不改 signed reasoning 字节                                                 |
| R06 / P1，需产品设计 | plugins privacy-gate 0.4.1，`80547ec2` / `9f02ad54`；结构化媒体、编码 blob 与签名位置识别；fail / guide                           | 上轮 M07 的媒体外发门禁继续保留。在原标准化 ModelRequest 投影与媒体策略边界设计可选严格模式；先完成本地提取再文本脱敏；image/PDF/video/工具结果及显式允许的路径要完整验收    | 不直接安装 middleware。不能静默禁用现有多模态能力，不能删除原历史/系统提示或只按 signature 字段名豁免。上游文档明确 hook timeout 仍可能 fail-open，不照搬其保证 |
| R07 / P2，需策略对齐 | `327fb5765`：Allow 仅影响新文本，旧发送前缀保持；`allowkept.go`                                                                   | 原 owner 已按策略 hash 隔离映射。当前改 allow 会创建新 scope，与上游“跨配置保旧前缀”不同；应先定义显式策略变更后的泄露授权、撤销和缓存语义，再谈迁移                         | 暂缓，不能为保 cache 删除策略隔离或复用外国映射；未在本轮证明成本收益                                                                                           |
| R08 / 已覆盖为主     | `b592c1fde`：已检查零命中与未检查分开；原 `maskrec/checked.go`                                                                    | 本地请求账本/隐私卡片已区分零、缺失、命中，并显示耗时和字节数；不需要新增 checked 文件与统计 owner                                                                           | 已有能力保留，58 项定向回归通过。后续扩规则类别可在原 observation 增安全计数，不保存敏感原值                                                                    |
| R09 / 不采用对应架构 | `db58a88a8` / `1d6d263ee`：远端 Magpie 按 fingerprint 去重；`319753d89` / `4cc20f93c`：key/group 覆盖；`0549e5301`：unmasked 路由 | LCode 当前由执行 App 的 ModelPrivacyOwner 唯一投影，Host/relay 不持有第二份映射；全局开关和供应商策略由原入口解析                                                            | 不复制 fingerprint 跳过头、网关 key/group 策略或第二层 masker。不得信任客户端“已脱敏”标记来绕过本机策略；保留 identity、lease 与单次派发边界                    |
| R10 / 探索           | `ac0b5c287`、`f1c9014cd` 与 `pii`：本地识别、公平调度、partial 结果；`59d9f5c7d` / `e4197144a` 惰性正则                           | 本地 NER 可改善自由文本姓名/地址识别，但当前 TypeScript 引擎没有此运行时。上游 AstrLink 的下载、CPU/CoreML、取消与未扫描内容语义需另立契约；不能将其“忙时仅规则”写为完整检查 | 暂缓新模型和自动下载；未测准确率/吞吐。Go 的 package 初始化优化不能直接证明 TS 性能收益；本地稀疏前缀已保留，需基准后再优化                                     |
| R11 / P2，需产品设计 | 既有 `more.go` 分类和 `shape.go` 伪同形 key                                                                                       | 可选身份证/银行卡/IBAN、home/IP 等分类，以及同形替代以减少格式校验失败；沿用原 policy schema 和 owner                                                                        | 暂缓。现有 phones/emails 开关不自动扩成所有个人类别；同形 key 必须证明不会在工具执行时残留假值，不能先取消未知占位符保护                                        |

当前全部 API/OAuth 共用本地 ModelPrivacyOwner，R01–R05 是公共入口候选，不分别在 Cursor、WorkBuddy、ZCode 等 vendor 包打同类补丁。本轮没有修改任何 OAuth、vendor 兼容补丁、Worker、许可证材料或锁文件；新增供应商和上轮其他领域遗留继续由[上一轮记录](upstream-absorption-2026-11-16-lcode.md)跟踪。

`internal/pii/guard/embedder.go` 的语义搜索、history-trim 的 Unicode/线性空白处理与其他 memory/output-strategy/window-warmup 变化属于相邻领域。延续 M07 的上下文裁剪项，本轮不把它们归入已吸收的脱敏增强，也不接入外部记忆服务。归类索引仍见[原 Magpie 路径表](upstream-absorption-2026-11-16/magpie-files.tsv)和[plugins 路径表](upstream-absorption-2026-11-16/plugins-files.tsv)。

## 后续实施边界与验收

以下是建议顺序，不是本轮已批准实施的行为 spec。进入实现前先更新上述领域 spec，并按架构治理生成目标模块上下文。

1. 第一批：R01/R02/R04，修字段上下文、完整秘密取值与正反例边界；测试必须证明旧实现失败，再修复。保持当前全局开关、provider 覆盖、allow 和持久化格式兼容。
2. 第二批：R03 的有证据类别、R05 的有限还原容错。钱包识别需校验反例，容错还原需工具执行拒绝与流式全切分点回归。
3. 独立设计：R06 严格媒体模式；明确阻止、提取后再发送、显式允许的产品规则与能力限制，禁止暗中改变用户多模态请求。模型 NER、同形 key、跨策略前缀迁移均另行评估。

所有批次维持以下 owner 与顺序：

```mermaid
sequenceDiagram
  participant S as Settings / 策略 owner
  participant R as Runtime / SessionStore 原历史
  participant P as 原 Privacy 投影
  participant O as ModelPrivacyOwner
  participant M as Runner / 模型
  S-->>P: 请求开始时冻结有效策略
  R->>P: 原历史、工具配对、workspaceIdentity / remoteSessionId
  P->>O: 按会话、分支、provider、策略读取原映射
  P->>P: 按业务字段识别并投影发送副本
  Note over P,M: 显式 block 或必要检查失败时在派发前终止
  P->>O: 原入口加密持久化映射，检查取消
  P->>M: 通过原准入的一次物理模型请求
  M-->>P: 原事件序列，签名可晚到
  P-->>R: 同 scope 还原；不透明 reasoning 保字节；未知工具 token 拒绝
  Note over R,M: Desktop continuous 与手机 replayable 复用原事实和事件；不增加 Host/relay 脱敏 owner
```

验收必须覆盖 generate/stream、tool arguments/完整工具续轮、取消/EOF/异常/晚到签名、原历史不变、加密先于发送、冷恢复与切 provider/策略。R01–R05 用真实 App/Runner 的本地 HTTP 夹具检查 wire 中秘密缺席、工具配对和精确 POST 数；新增界面/策略时还需桌面与 320px 手机 E2E、主题、语言、键盘及刷新。不得以这些场景已在旧功能通过，声称新行为已经验证。

## 分析阶段实际验证

| 层次                         | 实际命令 / 场景                                                                          | 本轮结果 / 限制                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 基线                         | `node scripts/check-workspace-freshness.mjs`                                             | 两次通过，ahead 2 / behind 0                                                                               |
| 既有隐私回归                 | `node --import tsx --test`，以下七个实际文件                                             | 58/58 通过；证明当前契约回归，不覆盖上述新缺口的修复                                                       |
| 诊断探针                     | Node 24.21.0 + tsx，通过 stdin 调用源码                                                  | 26 个场景实际执行；结构字段、漏扫、误扫、媒体和 token 语法结果见上表；不访问真实账号                       |
| 根检查                       | `pnpm typecheck` / `pnpm lint`                                                           | 均通过                                                                                                     |
| 格式 / 文档链接 / index 输入 | `pnpm fmt:check`、本地链接检查、`verify-release-inputs --source=index`、cached diff 检查 | 根格式通过；13 个相对链接存在；3072 个 index inputs 通过，保留 19 项已记录材料缺口；cached diff 无空白错误 |
| CLI 全量 typecheck/lint      | 未执行                                                                                   | 仅新增文档，没有 CLI 代码变更；定向隐私测试确实执行                                                        |
| 架构 / Worker / 构建 / UI    | 未执行                                                                                   | 文档专项，不改变模块边、DTO、生成输入或交互；不虚构新产品验收                                              |
| 真实厂商                     | 未执行                                                                                   | 本轮没有线上调用、付费、安装或运行程序替换                                                                 |

七个文件为：

- `apps/lcode-cli/packages/adapters/src/model/privacy-engine.test.ts`
- `apps/lcode-cli/packages/adapters/src/model/privacy-capacity.test.ts`
- `apps/lcode-cli/packages/adapters/src/model/privacy-model.test.ts`
- `apps/lcode-cli/packages/adapters/src/model/privacy-replay.test.ts`
- `apps/lcode-cli/packages/adapters/src/model/privacy-reasoning-stream.test.ts`
- `apps/lcode-cli/packages/adapters/src/model/privacy-upstream-corpus.test.ts`
- `apps/lcode-cli/packages/bootstrap/src/app/privacy-replay-wire.test.ts`

## 分析阶段提交、交付与下一轮

本轮只增加此记录，手写产品实现、测试、vendor 与生成文件净变更均为 0。上游仅 fetch，未改变两个检出的 main HEAD；zcode-full 的插件 pin 和现有兼容补丁保持。按根指令完成适用文档检查后创建独立文档 commit，不推送、不合并、不发布。

提交前快照仅包含本记录 1 个文件。根 typecheck/lint/格式、13 个相对链接与 index release inputs 均已验证；文档更新验证结果后重新格式化并校验暂存快照。commit SHA 随交付回复报告，避免在记录自身写入自引用哈希。

下一轮保留 R01–R07、R10–R11；R08 以已具备处理，R09 的对应网关架构不采用。R01/R02/R04 已具备明确本地复现，适合作为首批；其他项的重审条件分别是校验语料、恢复与工具安全回归、媒体产品规则、跨策略授权语义和本地模型依赖/性能证据。本轮没有完成任何缺口修复。

## 实施续轮：授权、基线与最终处置

2026-11-16，用户明确授权 R01–R06；探索项保留。实施起点为 `4567903d`，分支 `L-GO`，工作区和暂存区干净；freshness 通过，ahead 3 / behind 0。使用 Node 24.21.0 / pnpm 10.34.6，先完成架构检查和 lcode-cli/shared/ui 受控上下文，再更新[行为 spec](privacy-enhancement-2026-11-16.md)，补失败回归后实现。services 只扩展原 preferences 的测试，亦读取其受控上下文。

两个上游仍使用上表的固定目标 revision；本次没有再次拉取、快进两个检出或升级 vendor。最新增量与此前遗留的审阅边界不变。R06 原生实现 privacy-gate 的媒体检查原则，不安装它的 middleware，不复制网关、超时放行或新的状态所有者。

| 候选 | 最终处置与落点                                                                                            | 验收要点                                                                                                                          |
| ---- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| R01  | 已实现：`privacy-business-values.ts` 传递业务字段；工具结果 JSON 先解码再按值投影；字段上下文参与缓存摘要 | 普通值先出现不能绕过秘密字段；结构 ID、schema、配对与原历史不变；JSON 引号/反斜杠可准确恢复                                       |
| R02  | 已实现：共享 `privacy-secret-fields.ts` / `privacy-rules.ts`                                              | 完整带空格/转义密码、含点字面量、私有/访问 key、AWS、认证文本、Cloudflare、Redis 空用户名；真实 HTTP 授权头原样                   |
| R03  | 已实现：共享 `privacy-wallet-rules.ts` / BIP39 英文词表；结构化 Solana 数组用独立 WALLETARRAY 类型域      | WIF/BIP32 checksum、Solana seed-public、Stellar CRC 和明确私有格式；公钥/hash/签名反例；冷恢复后数字数组类型不变                  |
| R04  | 已实现：共享字段/值语义和手机号边界                                                                       | 空字段、公开代码成员/环境引用、路径、版本、非电话 ID 保持；带引号及业务字段中的含点秘密仍遮蔽；ACCOUNT_API_KEY 不被 count 误排除  |
| R05  | 已实现：`privacy-restoration.ts` 的有界同 scope 已知变体恢复及正常 EOF 尾部输出                           | 大小写/花括号/空格、逐切分点、长文本/相邻原子、JSON 转义；未知/畸形工具 token 拒绝，异常/取消不补发；签名 reasoning 保字节        |
| R06  | 已实现：原 ModelRequest 投影的 `privacy-media.ts`；共享可选 media schema 与原设置 UI                      | 默认 allow；block 零 POST；guide 固定类别提示/一次 POST；提取文本剥离媒体元数据；编码 blob/超预算拒绝；总开关与 provider 覆盖有效 |
| R07  | 按用户选择暂缓                                                                                            | 跨策略保留旧前缀需先定义授权、撤销、成本及缓存迁移；保持原 scope 隔离                                                             |
| R08  | 已有能力保留                                                                                              | 继续使用原 observation，不增加统计或存储 owner                                                                                    |
| R09  | 继续不采用对应网关架构                                                                                    | 原 App/ModelPrivacyOwner 是唯一投影者；Host/relay/账号调度和一次物理派发边界不变                                                  |
| R10  | 按用户选择暂缓                                                                                            | 本地 NER、下载/CPU/CoreML 运行时及调度仍无准确率、资源预算和产品契约；本轮仅测新增确定性规则开销                                  |
| R11  | 按用户选择暂缓                                                                                            | 不自动扩充个人类别或使用伪同形 key；需独立产品设计与工具恢复证据                                                                  |

原 owner、接口、事件顺序及 Desktop continuous / 手机 replayable 边界见新行为 spec 的时序图。无新协议命令、持久化字段、外发服务或下载行为；沿原 Settings、有效策略、ModelPrivacyOwner 和加密 values/sent 表。默认 media=allow 的 scope 摘要保持旧值，严格模式独立 scope。旧缓存会重新检查占位符之外的明文，避免增强规则被历史零命中或部分漏扫前缀绕过；保留旧映射及安全前缀，不做 R07 的跨策略迁移。

### 依赖、来源、插件与生成物

- 新增浏览器兼容 `@noble/curves` 2.4.0 / `@noble/hashes` 2.4.0；分别承担 Ed25519 关系与 SHA256，不手写密码原语。BIP39 是静态 2048 英文词表，不新增模型运行时。不存在自动安装或模型下载流程。
- 原生规则/恢复适配固定 Magpie `023a5637350bfc21020d486c7703fc2a23be366e`；词表的 Magpie 原字节 SHA256 为 `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`。原 python-mnemonic MIT 许可固定 `f3348b32217d2bacf7438f5c40e8da4653887c70`，版权及本地改写归属登记在原 copied-components 入口与声明产物。
- 16 个 vendor 包的 pin、原字节及兼容补丁全部保留；公共检测不在各 OAuth adapter 重复实现。共享 schema 改动后重新生成 `worker-source.ts` 和许可/inventory；Worker 为 2,626,839 字节。
- 浏览器规则独立 minified ESM bundle：原 1,960 字节，本次 55,558 字节（含密码库/词表）；不是完整应用体积差。91,000 字符普通文本，预热后 50 次平均约 5.12ms，仅为本机合成规则探针，不代表 NER 或线上延迟。节点、深度、字符、匹配和尾部预算有拒绝回归。

### 实施实际验证

先行回归实际出现过完整取值、业务字段、钱包、媒体和变体恢复的失败；边界复核又复现了 ACCOUNT_API_KEY 被 count 子串误排除、含点密码误判代码，以及完整原子跨 chunk 误切。修复后保留用例，不降低断言。完整工具轮次使用合成文件与 loopback HTTP，不读取真实会话或凭据。

| 验证               | 实际入口 / 场景                                                                                                                                                        | 结果                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 共享策略与引擎     | `node --import tsx --test`，shared policy 与 adapters 的 engine/capacity/model/replay/reasoning-stream/upstream-corpus/enhancement/wallet/media 十个文件               | 123/123 通过；旧缓存漏扫先红后绿                                                                                   |
| API/OAuth 公共入口 | `global-execution-policy.integration.test.ts`，从当前注册表派生 51 个身份，generate/stream 与支持协议                                                                  | 6/6 通过；两矩阵各 309 次 HTTP POST，共 618 次；全局开关、完整凭据与预算断言通过                                   |
| 完整工具轮次与媒体 | `privacy-tool-wire.test.ts`，真实 App/Runner/SDK，三协议 × generate/stream                                                                                             | 9/9 通过；工具输入恢复后实际 Read 成功，下一 POST 中秘密缺席/配对保留；block 零派发、guide 单派发                  |
| 原 wire 回放       | `privacy-replay-wire.test.ts`                                                                                                                                          | 4/4 通过；上述三个 wire 文件合计 19/19                                                                             |
| 远端/恢复          | 指定 UI tsconfig 的 `conversation-reconnect.test.ts`、`cold-event-boundaries.test.ts`、`sessionRuntimePreferences.test.ts`、`windowWorkspaceReconnectOwner.test.ts`    | 23/23 通过；live/replay、身份、旧 handler、迟到 ACK 与原 preferences 传递                                          |
| 生产 UI E2E        | `node --test packages/web/test/provider-management.test.mjs`                                                                                                           | 2/2 通过；全局/供应商保存刷新、键盘、中文/英文、1280px/320px、四主题；已查看桌面、zai-dark 与 sepia-light 手机截图 |
| 根检查             | `pnpm typecheck`、`pnpm lint`                                                                                                                                          | 通过                                                                                                               |
| 完整 CLI           | `pnpm --dir apps/lcode-cli typecheck` / `lint`                                                                                                                         | typecheck 27/27 tasks、lint 14/14 tasks 通过；lint 保留两个其他文件既有 warning，非零警告不冒充零警告              |
| 架构               | `pnpm architecture:check --changed`，开工及实现后                                                                                                                      | 通过，baseline/new/total 均 0                                                                                      |
| Web 生产构建       | `pnpm --filter @lcode/web build`                                                                                                                                       | 通过；保留现有大 chunk、静态与动态重复导入提示，不调整阈值                                                         |
| Worker 与许可      | `node scripts/build-auth-plugin-worker.mjs`、`node scripts/licenses.mjs notices`、`node --test scripts/desktop-agent-sync.test.mjs`、`node scripts/licenses.mjs check` | 生成成功；同步 7/7 通过；许可/新鲜度通过，19 项已登记材料债务继续保留                                              |
| 格式与文档         | `pnpm fmt:check` 及显式覆盖 CLI 新文件的 oxfmt；相对链接检查                                                                                                           | 通过；CLI 新文件均在 400 行内；17 个相对链接存在                                                                   |

真实厂商账号推理、macOS/Linux 原生打包及已安装应用替换未执行；本次是源码、生成 Worker、CLI 依赖包构建与浏览器验收，不声称完成线上或安装包验证。

### 延续项与提交

本次采用 6 项，保留已有 1 项，不采用架构 1 项，按用户选择暂缓 3 项（R07/R10/R11）；来源、价值与重审条件见原候选表及本节。相邻领域 M07 的其他上下文能力继续由前轮记录跟踪。实施提交只包含本任务的代码、测试、必要生成物、归属材料和 spec；自动创建功能 commit，不推送、不合并、不发布。

待提交快照共 33 个文件：手写生产 13 个（+569/-74，净 +495，涉及 lcode-cli/shared/ui，原 owner 不变），测试/夹具 9 个（+884/-14），依赖 2 个（+16/-0），生成物 3 个（+207/-22），spec 4 个，归属/许可原文 2 个。vendor 原字节净变更 0。`verify-release-inputs --source=index` 已通过，3078 个输入有效、19 项既有材料缺口保留；cached diff 无空白错误。提交 SHA 随交付回复报告。
