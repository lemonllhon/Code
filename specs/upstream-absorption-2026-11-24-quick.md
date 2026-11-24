# Amazon Quick 社区升级：2026-11-24

## 任务与基线

用户要求审阅 markmini1234/magpie-aws-quick，并升级 LCode Amazon Quick、吸收其他有效优化；实施、验证后自动 commit，不推送、不发布。基线 L-GO / 84693071 / 3.28.0，开工干净。根 freshness 已执行但 origin SSH 超时，不能确认根远端新鲜度。Node/pnpm 使用 mise 指定的 24.21.0/10.34.6。社区源直连失败后，仅本次 Git 命令使用现有系统代理完成获取，未改系统或 Git 配置。

| 上游                          | 原审阅/采用点                                    | 本轮目标与处理                                                                                                                   |
| ----------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| httpdone/magpie-aws-quick     | adf163c11bdffc74f3ab54af04b63328ec3ec3ed / 0.1.4 | c77f633a40145a80d3e2cdc930479d5871f728d7 / 0.1.7；获取并快进，完整审阅 10 commits / 20 变更文件                                  |
| markmini1234/magpie-aws-quick | 首次审阅                                         | 39a609aae65142420320d03f3f7cce4172ada591 / 0.2.8；获取完整 11 commits / 6 文件；参考机制，不复制另一条协议或无独立许可正文的代码 |
| Magpie / plugins 主仓         | 本地 d182300d7 / 18fa1467                        | 本轮只升级 Quick 社区插件，不拉取或宣称重审主仓新增量，其他轮次暂缓项仍延续                                                      |

领域规则先更新 [Quick spec](aws-quick-community-provider.md)。原历史故障未复现的 502 继续见 [前轮运行核查](aws-quick-runtime-failures-2026-11-23.md)，不因升级版本号而宣布已定位。

## 完整候选处置

完整索引：[httpdone 10 commits](upstream-quick-2026-11-24/httpdone-commits.tsv)、[20 变更文件](upstream-quick-2026-11-24/httpdone-files.tsv)、[markmini 11 commits](upstream-quick-2026-11-24/markmini-commits.tsv)、[6 文件](upstream-quick-2026-11-24/markmini-files.tsv)。其余 OAuth pin 保持原样；新增能力在 Quick 原 adapter，无公共凭据/调度写入路径变更。

| 来源/变化组                                      | 落点、收益与最终边界                                                                                                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| markmini da282a6 增量续接/再生成                 | 现有严格前缀内存 cache 已具备；补累计超帧长会话、重复输入、作用域隔离回归。不采用跨 Host fingerprint 或失败后隐藏第二次 HTTP POST                                                        |
| markmini 5d7cf6f 50000 字符/裁剪                 | 此为 HTTP userMessage；保持当前 WS 协议及诚实单帧限制。不静默截断系统/工具/最新输入，不把厂商线程窗口当作首帧大小                                                                        |
| markmini 12abea4 Cookie 轮换                     | 当前 Bearer/OIDC 不用 Cookie；审阅 Set-Cookie 替换/删除、授权页/聊天/额度读取全路径及并发写回风险。不引入并行凭据 owner；独立 HTTP 授权候选延续                                          |
| markmini 其余身份/多账号/额度/浏览器/eventstream | 原 Host 已有账号池和真实 entitlement，不退化为 alias 身份或第一额度窗口，不固定赠送小时。浏览器 CDP、自建资料目录、同步 IO 与宽泛 Cookie 采集不采用；其 CBOR/HTTP 解析不适用于 WS 原协议 |
| httpdone 39d4140 首响应/闲置/Quick 工具显示      | 升级原固定包，保留单个待完成 next，补首 chunk 不丢和闲置停止/取消验证。Quick 工具状态不注入模型 reasoning，事件/工具 owner 不变                                                          |
| httpdone 7a2cf6d 原生客户端工具接回/stop settle  | 仅已声明精确名称；保留实际参数、去重和单消息。接回后停止上游重写，下一轮携实际工具结果严格续接；不能近似名称获得本地权限                                                                 |
| httpdone fb1fe97 稳定设备 id/附件                | 接入 Host 私有 grant，稳定有效 UUID 与 WS/图片同值；不采用同步磁盘 device store、桌面凭据写回或另建设备 owner                                                                            |
| httpdone 221cdf8 / a2e616c UI 标记和工具提示     | 保留有界自定义提示，不清洗用户代码/文件正文；补工具操作说明，避免把实际写文件任务仅输出为代码文本                                                                                        |
| httpdone tools 容忍 JSON 外围标记                | 保留解析真实 JSON 的增强，仍执行完整声明名称和 schema 边界；不将截断/未知工具当有效调用                                                                                                  |
| httpdone attach/credman/oauth/test/docs/version  | 运行闭包仍原 13 文件+MIT，升级 pin；本地 async/短期凭据导入与 Host 刷新不变。新增的同步文件函数不进入活动 owner，原包测试与 LCode 实际 Worker 分别验证                                   |

## 补丁、所有权与验证

审阅另发现本地软预算/转义问题：20 KiB 用户、16 KiB 工具、2 KiB 旧工具、32 KiB 系统和降级工具 preamble 原本先裁剪再触发拒绝，即使整帧能容纳也失败。移除这些误拒绝，统一按完整 JSON/UTF-8 预算；补 50001 ASCII、40k 系统完整发送及控制字符转义超限零派发，没有提高实际 60 KiB 安全预算。提前 headers 的 next() 也保持由单消费口读到结果后才清空，保留同一 pending promise，避免间隙首 chunk 丢失。

先行红灯确认：旧包不能接回原生客户端工具、长度 code 被改为 502、设备 id 为空；旧单用户软限制误拒绝原本可容纳的 ASCII 输入。升级原字节后，补丁因新增映射命中数变化主动阻断过构建，已重新审阅并迁移精确锚点；未弱化 replacePinned 校验。类型检查对新增测试的可空 grant 报错后补实际非空断言，没有放宽类型门槛。原 Host/SDK 超限用例改为真正超出最终帧预算的输入，仍断言五次预算只尝试一次和零模型消息。

另以纯内存 mock fetch 实跑 markmini 的原 Cookie 代码：Set-Cookie 替换/删除、授权/页面/聊天三处轮换、写回、第二轮 conversationId 与增量文本均通过。该证据验证参考分支的机制，不表示 LCode 新增 Cookie 授权，不访问真实 AWS、系统浏览器或本机凭据。

进一步在实际 Host 上先复现“Worker 已返回 SSE 但 writeHead 没有把头发送到客户端”，再在原 ProviderAccountTransport 加 flushHeaders。回归在上游仍未发正文时接收到真实 HTTP headers，随后释放夹具并核对首段与 DONE。早发 headers 可能先于 user_message 到达夹具，所以测试等待请求接收事件后才释放正文，不以 sleep 或提高超时掩盖事件顺序。新增测试与协议不变；只影响原转发 owner，其他 OAuth/远端矩阵一并复验。

保留原字节；适配只在原 adapter 和有界构建副本补丁中完成。收敛上游已实现的取消 listener，保留严格历史/工具参数、无模糊重用、无隐藏重发、空正文错误、结构化错误分类、Host 网络/CA/代理、原资源回收。账号 CAS、配额、模型 retry 和本地工具仍归原 Host/Runner/Runtime。Desktop continuous 与手机 replayable 共享这些事实，不新增 RPC/业务状态。

测试不读取本机真实 Cookie/Token、不进行付费推理；原生平台和真实厂商限制单列。

| 验证层                    | 实际结果                                                                                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| httpdone 原包             | 123/123；全部现有 test/\*.test.mjs，原代码纯函数/模拟协议，非线上账号                                                                                                            |
| Quick 生产 Worker         | 原 worker/auth/network/stream/local 22 项及新增 upgrade 8 项在完整矩阵通过；含长会话/再生成、原生工具/结果/停止、精确权限、实际帧/转义、稳定设备、早 headers/首 chunk/闲置与取消 |
| Host / SDK / Runtime 边界 | provider-aws-quick-host 4/4，含真实 HTTP 早 headers；保留 generate/stream 冷恢复、超限和 schema 五次预算下只尝试一次、零模型派发                                                 |
| 完整供应商矩阵            | pnpm test:provider-routing：时序 45/45，功能 1867 通过、1 跳过、0 失败。跳过 Windows 下实际 POSIX launcher，不把模拟平台当真机执行                                               |
| 远端                      | pnpm test:remote-providers 36/36；账号/模型投影与重连，未新增远端 owner 或协议                                                                                                   |
| 根验证                    | pnpm typecheck、pnpm lint、pnpm fmt:check 通过；architecture:check --changed 的 violations/baseline/new 均为 0                                                                   |
| 生成与许可                | Worker 2,982,276 bytes；desktop-agent-sync 7/7，win32-x64 Agent 构建通过；notice/inventory 与许可检查通过，保留既有 19 项材料债务                                                |
| 暂存快照                  | index 3119 项输入与 git diff --cached --check 通过；从 index 导出源码重建 Worker 相同，SHA-256 4d457bcded8a44e1d7af98985c97c6d7da53bcdd8142802d7ff19cbfec63ddf8                  |
| 线上与原生平台            | AWS 真账号/付费推理、Opus 型号、macOS/Linux 原生登录均未执行。本机现有客户端与凭据未改，未生成安装包                                                                             |

本轮 34 文件：人工实现/维护入口 8 个（+102/-26 行），测试 5 个（+376/-3），vendor/来源元数据 11 个（+415/-50），生成物 3 个（+82/-82），文档/审阅索引 7 个。原字节与生成物不算原创实现量。没有 CLI 产品代码修改；Agent 构建依赖原 CLI 构建入口，未为 Quick 新建安装器或依赖。提交后以原 verify:pre-push 核对 HEAD，此命令不推送。

## 延续项

| 候选                           | 条件与边界                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Quick HTTP Cookie/CSRF 登录    | 与 OAuth/WS 是独立协议，需单独的账号身份、Cookie 原子轮换、并发 CAS、取消/退出与能力目录验收；本轮不改已有账号通路 |
| 静默历史/系统裁剪              | 不采用；协议无法容纳的完整请求仍交回原上下文压缩/明确输入错误，不能用删上下文伪装成功                              |
| 原线上 502 与厂商模型名称/性能 | 没有线上验证条件不能归因或承诺 Opus 型号，保留服务端档位名称和前轮安全诊断                                         |
