# AWS Quick 运行故障核查与错误分类

## 证据和结论

本轮基线 L-GO / 3b8c3c4e（3.27.6），开工工作区干净，freshness 通过。调查两次用户报告的实际会话；只读取对应本地日志和请求结构，不提交会话 ID、用户正文、路径、凭据或原始日志。已安装客户端为 3.27.5，未替换其文件、修改账号或自动重放线上请求。

- “一直思考”的主轮次耗时约 92 秒，有正文、正常 stop 和 turn.completed；没有证据表明主轮次无限挂起。后续 composer_prediction / project_memory_extract 曾出现冷却、超时和 WebSocket 建连失败；它们属于后台请求，不能与主轮次混为一谈。实际厂商首字节延迟的原因没有帧级证据，不能声称已经修复服务端延迟。
- “一直重试”的第一次主轮次尝试 4 次后被取消，再提交后的主轮次共尝试 11 次，均表现为 502。将相同记录的输入仅送往本地夹具时，当前 Worker、已安装 Worker 和隔离 Host 都返回 413、零 user_message。请求超过了社区 Quick 单帧限制，但原运行环境为何成为 502 还未复现；不能把隔离结果当成原异常的唯一因果证明。
- 独立复现了公共错误投影缺陷：Worker 的 ToolSchemaCompatibilityError 跨线程保留固定 code/context，但 Host transport 通用 catch 丢弃这些事实，返回可重试的 502。此缺陷已修复；没有证据证明它就是上述历史 502 的起因。
- 还复现了首段 SSE 之后的异常静默断流，补充固定 response 阶段诊断。新测试等待日志事件本身，不以客户端先收到断链作为 Host 已完成异常处理的证明。

## 本轮变更

行为先更新在 [领域 spec](aws-quick-community-provider.md)，再补失败回归。公共错误投影与安全诊断沿原 ProviderAccountTransport；Quick 单帧差异留在构建副本补丁。账号、模型请求准入、重试、额度、stream/snapshot 和远程 owner 均未新增写入路径。

- Quick 单帧超限保留 413，使用 aws_quick_frame_limit / invalid_request_error，说明需缩减上下文或工具定义；保留完整输入，不删除系统提示或放宽帧预算。
- Host 验证固定 schema 编译错误契约后返回 400 / invalid_model_request / retryable=false；仅伪造错误名不改变未知异常分类。
- 未知异常仍为原 502；增加 oauth_model_transport_exception、安全的 admission/execute/feedback/response 阶段与允许列表错误类别。响应和原 service logger 都不携带原异常文字、stack、请求/响应体、认证票据、真实地址或路径。
- SDK 回归夹具增加可选请求与重试预算，默认参数沿用原值。实际 Host→Worker→SDK/Runner 在 5 次预算下，对超帧和 Worker schema 错误只尝试 1 次，零 user_message；原 generate/stream 冷恢复继续通过。

## 验证与交付边界

定向回归的先行红灯包括数字 413 code、跨线程 schema 被改为 502、未知错误无固定诊断、SSE 已开始后的诊断缺失。早期类型检查发现新增测试 json() 为 unknown，已显式声明测试读取的响应形状；未降低类型或 Lint 门槛。

| 验证                            | 实际结果                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker / Host / SDK / transport | 15 项相关用例在最终完整矩阵通过；包括 5 次预算下只尝试 1 次、零模型消息和断流诊断隐私                                                              |
| pnpm test:provider-routing      | 时序 45/45；功能 1856 通过、1 跳过、0 失败；跳过的是 Windows 下的 POSIX launcher                                                                   |
| 根 pnpm typecheck / pnpm lint   | 通过；架构 violations/baseline/new 均为 0                                                                                                          |
| CLI typecheck / lint            | 27/27 与 14/14；只改变测试夹具，没有改变 Runner 重试政策                                                                                           |
| pnpm fmt:check                  | 通过；本轮未带入无关文件的格式修改                                                                                                                 |
| 生成与交付                      | Worker 2,977,997 bytes；win32-x64 Agent 构建通过，生成同步 7/7；许可检查通过，保留既有 19 项材料债务                                               |
| 提交快照                        | index 3119 项输入与 diff --check 通过；从 index 导出源码重建 Worker 一致，SHA-256 effd7f7858a07d7392bdc640b105a3a3c58b48a77a60a2f6f78013e790e0538a |
| 真实厂商 / 原生平台             | 未重放真实 AWS 请求；没有更改运行中客户端；macOS/Linux 未做本轮原生实机测试                                                                        |

本轮共 10 个文件：实现 2 个（+96/-4 行）、测试/夹具 4 个（+187/-4）、文档 2 个、生成物 2 个。完整矩阵在修正日志事件断言的顺序后重新执行通过；没有以一次定向绿灯替代最终矩阵。提交后继续用当前 verify:pre-push 核对 HEAD，不执行实际推送。

只交付源码、生成 Worker、必要 inventory 和本地 win32-x64 Agent 构建；不生成安装包、不修改正在运行的旧客户端、不推送、不发布。原运行环境若仍有 502，新版本安全诊断将标明原先缺失的阶段/类别，后续以该证据继续排查，不能用扩大重试次数掩盖原因。
