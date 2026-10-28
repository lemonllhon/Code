# OAuth 插件与公共事实机制升级

## 范围和规则

实施已确认的 P0/P1：ZCode 0.1.33、Qoder 0.2.45、WorkBuddy 0.1.41、Cursor 0.2.26、MiniMax 0.1.7、Kiro 0.1.18、Trae 0.2.23。固定 plugins c0a0fd1 的 Git 原字节并校验哈希，其他插件 pin 保持。升级已有 OAuth 渠道，不新增 QwenWork、费用开关或第二条登录路径。

- ZCode：吸收原客户端凭据位置、套餐模型、账号/session 身份、风控/并发分类。忙碌只返回原 Runner，禁止插件内部重发模型 POST。
- Qoder：仅固定 hook 明确给出同单位 Total credits 时，将其顺序消耗的组成池投影为 informational；不同单位或无权威聚合的限制继续独立执行。保留历史 reasoning、工具解析、Host session/turn 隔离，并在 busy 时关闭响应流且不重发。
- WorkBuddy：国内 Claude 使用 Messages，国际仍走 Chat；保留 reasoning 历史、新客户端头和数值钱包。钱包 balance 转 canonical remaining，不伪造钱包 limit/percent；同时存在完整周期池及同单位、同模型范围的钱包时，原标准化入口投影为一个可用余额窗口，明细 informational，不能把已耗尽赠额当作独立硬限制。缺数字/单位或范围不一致不聚合。明确零仍耗尽，未知仍受 probe 管理。期限 runsOutAt/runsOut 分别投影 expiringAt/expiringAmount，表达余额子集到期事实，不能使整钱包在子集到期时失效，也不冒充套餐到期/重置。
- Cursor：吸收团队头、原生模型映射和流/工具停滞处理。MiniMax：设备授权临时失败保留原 code/verifier，取消/截止仍生效。Trae：签到回读、奖励不重复计数和模型 effort。
- Kiro：按 Base64 长度约束图片，仅修改本次请求副本；Node 环境提供有界 PNG/JPEG 处理能力，保留原历史，其他格式或无法处理时沿上游明确说明语义，不丢失其他消息。

## 公共机制、所有者和接口

ProviderAccountQuotas 继续唯一持有读数、flight、TTL、修订和恢复时间；新增钱包与到期事实经共享严格 DTO 投影。Scheduler 仍唯一持有预留、probe、借记，不因刷新清除未覆盖消费。不跨单位求和，不把任意 aside 当成权限。

周期池与无总量钱包的组合也只投影可证明的 remaining；钱包历史消费未知，不能用其当前余额充当初始总量，伪造组合 limit/usedPercent。

Worker 边界把签到 until 映射到既有 validUntil，只输出严格字段。ProviderAccountCheckins 根据有效截止优先判断是否需再次签到（活动可跨自然日），失败不缓存为成功；保留账号锁、幂等、取消与重授权隔离。

ProviderAccounts 中的目录 owner 合并手动、登录后和自动目录读取。启动后 2 分钟首扫、每小时检查、成功目录超过 45 分钟才刷新；失败按下次扫描重试并保留上一份成功模型及计费信息。没有历史读取时间的已启用旧账号首扫刷新；禁用/删除/重授权/退出取消旧 flight，晚到结果必须通过原凭据代次校验。目录扫描不持有推理锁，不扫描其他 Host；只复用原 per-account 刷新锁和存储提交入口。

目录读取以 60 秒取消信号限制 IO；忽略取消的旧结果不能提交，账号锁仍等待实际操作结束，不提前放行另一轮凭据写入。超时保留旧目录并投影安全错误。

接近限额（已用 >=95%）且读数超过 15 秒时，请求准备通过原 quota flight 提高新鲜度；其余仍用原 60 秒 TTL。临时失败保留原 1/2/4/8/16/30 秒恢复，不增加另一套计时缓存。

```mermaid
sequenceDiagram
  participant C as Desktop continuous / 手机 replayable
  participant H as 原 Host 账号 owner
  participant D as 固定 OAuth driver
  participant Q as 原 quota/catalog/checkin owner
  participant R as 原 Scheduler / Runner
  H->>Q: 自动扫描、手动刷新或请求前准备
  Q->>D: 合并同账号读取、原取消与凭据锁
  D-->>Q: 模型、额度、签到截止事实
  Q->>H: 校验 epoch/generation，经原存储提交
  C->>R: 原 accepted 输入和 attempt
  R->>Q: 读取当前标准事实
  R->>D: 唯一模型 POST
  D-->>R: 成功 / 原失败与 busy
  Note over H,R: 不新增 Host、队列或模型 POST 重试；远端身份/owner lease/stale run 不变。
```

## 验收

先加失败回归：Qoder 套餐耗尽但充值池可用、所有池耗尽、跨单位不能聚合；WorkBuddy 正/零/缺失钱包、到期数字及严格 DTO 往返；活动跨午夜和 10:00 截止；自动目录 TTL、失败保留、并发合并、禁用/重授权/退出晚到；近限额请求合并刷新及失败恢复。

实际固定插件/Worker 覆盖七家新协议，以及模型 POST 单次、历史消息、取消、缓存计数和原账号事实边界。执行完整 provider-routing、远端 provider、相关插件测试；重新生成并校验 Worker/许可证库存；执行 pnpm typecheck、pnpm lint、changed 架构与定向格式检查。无真实账号调用或安装包验证时如实说明；不发布、不提交或更改运行中的客户端。

## 实际验证（2026-10-28）

- 开工 freshness 通过；实施与最终验证使用 Node 24.21.0、pnpm 10.34.6。保留工作区原有品牌、UI、搜索和终端改动。
- 新回归先实际失败再修复：顺序池误耗尽、钱包数字丢失、活动跨午夜、近限额刷新、目录 owner/截止取消、ZCode 3.16 本机凭据；组合钱包虚构分母的严格断言先失败，改为仅投影 remaining 后通过。
- provider-auth/plugins 目录的全部测试：414/414 通过，0 失败/取消。覆盖真实内嵌 Worker 的七家协议、单次模型 POST、区域与凭据隔离；GLM-5.3-Flash 的模拟流、Coding Plan、Start Plan 和风控分类均通过。
- 最终根 pnpm test:provider-routing：1326/1326 通过，0 失败/取消，包含新增目录截止和 PNG/JPEG 场景。首轮并发运行出现的 100k Key 性能超时已在冻结源码的最终执行中通过，没有放宽测试阈值。
- 远端 provider 两个测试文件与签到 owner 合并执行：28/28 通过，含严格 DTO 的余额子集到期事实和原 Host 路由；最终 WorkBuddy 实际插件到 Host 与公共标准化定向执行 28/28，通过独立及周期加钱包正反场景。
- 根 pnpm typecheck、pnpm lint 均通过；最终 changed 架构检查 baseline=0、new=0。模块为 shared、services、provider-node 与根测试/维护脚本；无新增跨模块实现导入，状态所有者与双 delivery 链路保持规格中的原边界。
- Worker 已重新生成，源码重现比较一致，内嵌代码 2323562 字节；生成文件 SHA-256 为 0b96712441e80becf0b20c699f20303501f8f79d7bd193666db8ad68210f6ff4。原始 vendor 哈希逐项验证；desktop-agent-sync 7/7 通过，许可证库存重建及 readReleaseVerifiedNotices 校验通过。
- 定向格式与 diff 空白检查通过。所有供应商 IO 使用合成凭据与本地夹具；未执行真实账号调用、安装包更新、提交或发布。
- 源码改动统计：39 个文件，+1366/-142，净增 1224 行；排除原始 vendor、生成 Worker、锁文件、库存及原有无关改动。
