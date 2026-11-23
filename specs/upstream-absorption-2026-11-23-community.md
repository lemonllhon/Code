# 社区插件吸收：2026-11-23 / Amazon Quick 与 DuMate 复核

## 任务与基线

用户授权把 httpdone/magpie-aws-quick 适配进 LCode，并检查此前社区插件更新；沿用先 spec、失败回归、验证后自动 commit，不推送、不发布。本轮不扩大为 Magpie/plugins 主仓新一轮升级；通用遗留项继续见 [前一轮记录](upstream-absorption-2026-11-23-lcode.md)。

- 开工 L-GO / `9cff0cba`，干净，Node 24.21.0 / pnpm 10.34.6。
- 根 freshness 已运行，origin SSH 连接关闭，未确认根远端新鲜度；社区源 HTTPS git 查询与 AWS Quick clone 成功，不能互相替代。
- 期间另一个任务独立提交 UI 项目规则为 `56ba2aec`，保留其文件和提交；本轮最终生成物以当前提交基线和本轮源重建。

| 社区源                    | 上次审阅/采用点                                  | 本轮默认分支 HEAD                                | 实际处理                                          |
| ------------------------- | ------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------- |
| httpdone/magpie-aws-quick | 新接入                                           | adf163c11bdffc74f3ab54af04b63328ec3ec3ed / 0.1.4 | 固定 Git 原字节；33 commits、30 文件全量分组审阅  |
| R227BOUT/magpie-dumate    | 1d950b324b971fa162183d8114ce38a9ea411559 / 0.3.0 | 与原采用点一致                                   | 无增量，保留当前 pin 与 LCode adapter，复验原功能 |
| RanceLee233/dumate-rance  | 9d58daa23abd41dac769fa557810757c3c622f37 / 0.3.1 | 与原审阅点一致                                   | 无增量；贡献已进入当前 DuMate，保持唯一渠道       |

原始索引：[AWS Quick commits](upstream-community-2026-11-23/aws-quick-commits.tsv)、[全部文件处置](upstream-community-2026-11-23/aws-quick-files.tsv)、[社区采用点](upstream-community-2026-11-23/community-pins.tsv)。所有 pin、逐文件 SHA-256 和许可在 vendor/manifest.json；不运行上游安装脚本，无新增 npm 运行依赖。

## 候选处置与 LCode 落点

| 候选/来源                           | 上游行为                                                | 适配与边界                                                                                                                                      | 验收/处置                                         |
| ----------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| index / package 元数据              | 独立 provider，默认磁盘 OAuth/线程存储、outpost、并发槽 | 新增唯一 aws-quick；替换入口为原 Host 账号适配；不启用第二个 gateway、队列、凭据库或安装器                                                      | 采用协议，不复制上游业务 owner                    |
| oauth.mjs                           | 动态 OIDC、两阶段发现、PKCE、浏览器/复制链接、轮换      | 原 challenge 与 Host grant；nonce/state/PKCE 校验；复制方式用显式首次发现地址，不写社区发现文件；刷新沿原单飞/CAS                               | 已实现并实跑实际 Worker 模拟 OAuth                |
| credman / wincred / outpost         | Windows 读写钥匙环，其他平台启动/解压官方后端           | Windows 只读激活/唯一凭据；缺依赖或歧义单独诊断；其他平台及到期续用通过已安装官方后端短期读取；不自行下载/解压、不复制桌面轮换凭据              | 已实现；原父 transport 回收子树，真机系统存储另列 |
| handler / QuickSocket               | 原生双向 WS → Chat/SSE，默认连接缓存与失败重发          | 一次 user_message；无 ACK 不算握手完成；取消可中断建连/等待，EOF/取消清理独立 WS/dispatcher；结构化限流 429，空正文错误，诊断注记不进入模型历史 | 已实现；真实 WS 夹具、单消息与清理断言            |
| sessions.mjs / 430edec              | hash 链 + 模糊锚点 + 网关 session 回退 + 磁盘缓存       | 仅完整历史严格前缀、完整 Host key 作用域、原账号与 system/tool schema；参数/图像/工作区变化不续用；有界内存缓存                                 | 已实现；不接受“相似历史”等价                      |
| tools / translate                   | 文本工具约定、档位、图片和上下文；过大时裁剪            | 诚实显示 fast/balanced/smart/advanced 为服务端档位；声明工具才能返回给本地 owner；不将 Quick 内置工具当本地授权；超限返回 413                   | 已实现；非 ACP，无模型名替换                      |
| attach / c7e0fc2                    | 大图片上传、DLP、invokeAgent 文件传输                   | Host 网络；仅豁免已验证的 upload/DLP 与 files/upload RPC，不豁免通用 invokeAgent；失败不伪装图片已送达                                          | 已实现；大/小图片与零隐藏模型请求                 |
| usage / c721012                     | 额度小时、试用、cost/context/resolved-model 与 cache    | 保留真实数值和不同 entitlement；未知不变 0、无证据不猜月初 reset；保留 cache write 与服务端 usage，原账本处理实际消费                           | 已实现；真实权限/成本仍需厂商验证                 |
| bin/serve                           | 独立 HTTP 代理                                          | LCode 已有 Host，不能另起产品 gateway                                                                                                           | 不采用                                            |
| README / PROTOCOL / LICENSE / tests | 协议、限制、MIT、30 个文件中测试/交付材料               | 保留来源/MIT，六组纯/模拟上游测试实跑；不复制图标或宣称授权品牌素材                                                                             | 已审阅，许可证和原字节入库存                      |
| 两个 DuMate 社区源                  | 远端无新提交                                            | 不制造新版本，不重复注册；原桌面/浏览器 Cookie、模型快照与 Host 恢复沿用                                                                        | 原用例随矩阵复验                                  |

## 产品规则、所有权与补丁

完整行为与 Mermaid 时序见 [领域 spec](aws-quick-community-provider.md)。账号、额度、调度、重试、工具和恢复仍各归原 owner；Worker 只拥有临时 OAuth challenge、WS 和协议 thread cache。Desktop continuous 与手机 replayable 共用 Host；未新增持久化/共享业务协议。

- 新维护入口 `scripts/sync-aws-quick-vendor.mjs <checkout>` 从固定 Git 对象复制 13 个运行/元数据文件与 MIT，工作区脏字节不会混入。主 plugins 同步入口已有社区条目保留逻辑，不会抹掉 AWS Quick/DuMate。
- 构建副本补丁关闭发现文件写入、模糊匹配/会话头回退、隐式重发/裁剪；严格工具缓存保存实际参数。运行入口不调用上游磁盘凭据 store、桌面写回或解压逻辑。
- HTTP 原网络 owner 与 WS 共同复用提取后的 dispatcher 工厂，沿用代理/CA 实现；没有全局 dispatcher。新操作读取新代理，原进行中操作保留原网络事实。
- `child-stop/child-stopped` 是内部 Worker 请求，原 PluginChildOwner 执行已登记子树清理；未知 PID 不操作，重复清理共用结果。未修改 Desktop/Agent stdio 协议。
- SDK 测试夹具增加可选 channelId/modelId，默认值保留；让真实 SDK 使用 Quick 的 smart 档位，不通过容忍未知 model 来伪造成功。
- 原授权表单仅增加回调地址标签及窄屏动作换行；使用原 hooks、平台、账号状态和本地化，未新增 UI 账号状态。

## 失败回归与实际验证

先补渠道缺失、子树操作清理、依赖分类、容量错误/空 EOF、窄屏取消裁切等失败，再实现；不是删除断言后通过。实际测试日志是本地夹具证据，不是 AWS/Baidu 线上证明。

| 层次              | 实际命令/场景                                                                       | 结果                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上游协议          | translate / tools / sessions / oauth / attach / usage 六组                          | 66/66；上游原源的纯函数与模拟服务，不访问真实账号                                                                                                                            |
| Quick Worker      | aws-quick worker/auth/stream/network/local                                          | 22/22；真实 HTTP/WS 夹具、OAuth、图片、工具、严格续轮、取消、代理热更新与依赖分类                                                                                            |
| Host/SDK          | provider-aws-quick-host.test.mjs                                                    | 1/1；generate/stream、删除桌面夹具后重建 Host、公开视图无秘密、两次 user_message                                                                                             |
| 子树 owner        | transport-children.test.ts                                                          | 4/4；未知 PID、共享清理 Promise、Worker 运行中回收孙进程、dispose/crash                                                                                                      |
| UI                | provider-aws-quick + provider-dumate                                                | 4/4；1280 中文、320 英文，三种实际方法、复制/取消/完成与参数提交；已检查截图，取消完整可见                                                                                   |
| 根/CLI            | pnpm typecheck / pnpm lint；pnpm --dir apps/lcode-cli typecheck / lint              | 全部通过；CLI 类型检查 27/27、Lint 14/14，未将已有失败记为通过                                                                                                               |
| 格式/架构         | pnpm fmt:check；本轮文件定向格式检查；pnpm architecture:check --changed             | 本轮文件格式通过，架构 violations/baseline/new 全为 0；全仓格式仅已有的 packages/desktop/scripts/prompt-run-history.e2e.test.mjs 失败，未改该无关文件                        |
| 路由/公共网络     | pnpm test:provider-routing；原网络六文件；pnpm test:remote-providers                | 时序 45/45；功能 1850 通过、1 跳过、0 失败；公共网络 37/37、远端 36/36。跳过的是 Windows 上不能实际执行的 POSIX launcher                                                     |
| Worker/Agent/许可 | 原生成、build-desktop-agent-cli、desktop-agent-sync、notice/inventory 与 index/HEAD | Worker 2,976,952 bytes；win32-x64 Agent 构建通过，生成同步 7/7；库存 1205 个包版本、46 个复制组件、18 个原生归档；许可检查通过并保留原有 19 项材料债务；提交快照校验见交付段 |
| 真实厂商/平台     | AWS/Baidu、macOS/Linux 原生凭据和官方后端                                           | 未执行；没有读本机真实凭据、发付费推理、改桌面应用或系统钥匙环                                                                                                               |

早期 UI 导航曾遇到本机 ERR_NO_BUFFER_SPACE；独立复测通过，未增加测试重试或放宽交互等待。后续截图发现了真实窄屏动作裁切，补 bounds 断言确认红灯，再修 flex-wrap；只断言页面无横向滚动不足以发现该问题。根 lint 的文件行数问题通过提取原网络 dispatcher 工厂及 Worker 清理 RPC 关联解决，没有修改规则或压缩代码规避。

首轮完整矩阵有两项旧夹具失败：隔离 vendor 的测试 stub 尚缺新入口导出、本地化契约仍断言 26 个渠道；补齐导出和更新为实际 27 个渠道后，原惰性加载与完整文案断言保留，最终完整矩阵通过。账号大小写归一回归也先确认失败，再按邮箱大小写与 account_id 空白的身份规则修复；没有改变租户隔离。

## 交付与后续

本轮自有源、测试、固定原字节、MIT 来源、Worker、notice/inventory 与审阅记录同一功能提交；只提交本任务文件，不推送、不发布。共 71 个文件：人工实现与维护入口 31 个（+1258/-71 行）、回归与夹具 14 个（+1174/-5）、固定 vendor/来源元数据 16 个（+3943/-0）、生成物 3 个（+359/-31）、spec/审阅文档 7 个。上游原字节与生成量不计为原创实现量。

暂存快照校验通过：`node scripts/verify-release-inputs.mjs --source=index` 验证 3119 个输入并保留既有 19 项材料债务，`git diff --cached --check` 通过。另从 index 导出完整源码、仅连接已安装依赖并重新生成 Worker，SHA-256 与暂存生成物一致：`bc5541c072c2fd25acafd253a86bbd7008e00c7ee7e3aa49a5a4b8df5d89a2d1`。新 UI 用例加入精确 Git 忽略例外；11 个 vendor/lib 源文件也已纳入暂存，不能依赖被全局规则忽略的工作区文件完成交付。

已构建并暂存本地 win32-x64 Agent 运行产物；运行产物不进入 Git。未生成安装包，运行中的旧应用不会因源码提交自动更新。提交后使用当前 `pnpm verify:pre-push` 再核对 HEAD 的声明输入、Worker 同步、Lint 和架构，此命令本身不推送。

| 后续验证/限制                                      | 当前边界与触发条件                                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 真实 AWS 登录、权益、文本/工具/图片续轮            | 需要明确授权账号及成本范围；夹具与参考目录不承诺账号可用性                                                                                                         |
| macOS/Linux/Windows 系统凭据和官方 quickwork-agent | 已核对路径/分支夹具，真机导入/到期轮换仍需本平台已安装并登录环境                                                                                                   |
| Quick 内部协议变化                                 | 以固定 revision/完整回归重审；不自动拉 latest 或依赖其私有内部稳定性                                                                                               |
| 1M 上下文与单次 frame 上限                         | 1M 为服务端线程窗口，单帧仍受协议约 64KB 限制；严格续轮不能证明时重开/413，不额外发用户消息偷渡历史。64K 输出为目录元数据，未证明服务端按 caller max_tokens 硬截断 |
| 桌面短期快照到期                                   | 仍需要原桌面后端可用；只有浏览器 OAuth 的独立 refresh token 由 Host 续期，不消费复制的桌面轮换秘密                                                                 |

本轮无其他已知社区源增量遗漏；上一轮非社区候选仍在原记录延续，不因本次新渠道接入消失。
