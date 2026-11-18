# OAuth 生命周期、计费路径和插件升级

> 当前状态：旧 `antigravity` HTTP 渠道已按 [移除规范](./antigravity-http-removal.md) 删除；Gemini CLI 与 `antigravity-cli` 保留（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)）。下文涉及旧 HTTP 渠道的规则和验证仅作为历史记录，不再表示现有功能。

## 范围与来源

以 plugins `8ebbaa58809057ec8f0955403c3bb9be55267017` 与 Magpie `99c2567cfa52aa9cd986b1ba7d954891695a7e03` 为审阅来源，固定 Git 原始字节及哈希。升级现有 OAuth 插件：Cline 0.1.11、CommandCode 0.1.19、Cursor 0.2.32、Devin 0.1.26、Factory 0.1.41、Grok 0.2.2、Kiro 0.1.20、Qoder 0.2.50、Trae 0.2.25、WorkBuddy 0.2.0、ZCode 0.1.35、Zed 0.1.11；MiniMax 0.1.7、MiMo 0.1.9 无版本变化。Zen Free 不是 OAuth，本轮保持原 pin。

不接入 CatPaw、Loomy、OrcaTerm；不新增 Kimi Work、QwenWork 渠道。Codex WebSocket、Kiro 内置多轮搜索、付费路径开关属于后续产品范围，本轮不得通过上游默认值静默启用。保留当前账号、区域、组织和显式模型选择。

## P0：凭据与推理边界

- 原 NativeAccountRefresh / Worker refresh 是唯一轮换入口，ProviderAccountContext 是唯一凭据及授权状态提交入口。刷新单飞、物理收尾登记、文件锁、generation / restoreEpoch / owner fencing 保持。
- OpenAI 刷新读取有界错误体，只投影 HTTP 状态及允许的业务代码。400 invalid_grant、refresh_token_expired/reused/invalidated 等明确证据表示当前授权永久失效；裸 401、403、429、5xx、其他 400 和网络失败不据此退出。永久失效经刷新开始时捕获的 CAS 报告，旧请求不得使重新授权的账号退出。错误和日志不得带 token、厂商原始报文或身份。
- Codex 刷新、目录、额度复用同一组原生客户端头；ChatGPT API 保持独立动态 client/resource 授权，不混用 Codex 身份。
- Gemini / Antigravity 在自身刷新端点明确返回 400 invalid_grant 时复用同一捕获 CAS 的失效通道；其他 HTTP 状态仍为临时失败。额度读取自行完成的捕获式轮换必须推进该 flight 的代次，不得误当作其他 Host 的重新授权。
- Qoder 过期 job 凭据可在原锁中续期，但增强路由每 attempt 最多一次模型 POST，首次拒绝交还 Runner。Cline 默认上游回退、WorkBuddy 续期/协议回退、ZCode busy、Grok 续期同样不得绕过许可。显式用户上游 pin 不被覆盖。
- Kiro 工具 schema 与登录失效修复可吸收；上游内置搜索的多次模型调用在路由许可未支持前禁止启用。

## P0：计费路径事实

Worker 在固定 Cursor 分支明确标记 included / on-demand 角色及其可执行性；Host 公共标准化入口处理角色，不把任意 aside 当权限，也不再依赖逐项增加显示名。合并 Weekly/Monthly/Included、Enterprise、旧 Cursor Models/Other Models 使用同一规则：存在可执行 On-demand 时，included 仅作信息；included-only 或 On-demand 不可用时 included 继续硬限制。有限 On-demand cap 仍硬限制，无限提示不制造 0 额度。金额仅转换一次，明确零与缺失严格区分。

ProviderAccountQuotas 唯一拥有读取、flight、质量、新鲜度；Scheduler 唯一拥有预留、probe、借记。目录、额度和凭据有效期分别处理。Codex 空闲账号目录按日维护；活跃请求和额度恢复保留原及时刷新，不用背景扫描代替请求前准备。

## P1：供应商兼容与会话归属

- WorkBuddy 升级区域客户端头、Chat gzip、默认 effort 与有界解析。Messages 保留原协议，显式 effort 优先。会话和 turn 归属只从 Host 的 workspace identity / remoteSessionId / session / turn 事实派生，不能按提示词合并，也不能信任外部私有字段；不同账号仍使用独立 Worker。
- WorkBuddy 国际免费模型用量只能从 LCode 既有 Agent usage 存储经公开服务读取，按 accountConnectionId 和渠道隔离。标注本地观测、覆盖范围和缺失用量，不把局部历史伪装成厂商余量或产生硬性 quota-exhausted。插件不得自行读取 Magpie usage.jsonl 或用户目录。既有 vendor 钱包和周期事实保持独立。
- Devin schema、Factory usage-policy 错误与 prompt、CommandCode signed-out、Trae schema/cache、Grok Responses 头、Zed org/catalog/system 修复随 pin 吸收，移除已被上游覆盖的重复补丁。保留 LCode 图片、取消、组织 CAS 和单次请求约束。
- Antigravity 对明确拒绝 entitlement 的模型目录 400 按账号凭据身份 / project / tier 缓存 24 小时；网络、429、5xx 不缓存。凭据/项目/套餐改变自然隔离，缓存有界，不影响推理授权判断。

## 公共机制：签到副作用和维护

签到严格 DTO 新增可选 effects（quotaChanged、catalogChanged），只承载布尔副作用事实，不带原始 message、身份或凭据。原 ProviderAccountCheckins 在账号锁内提交结果后才失效旧读数；目录刷新复用 ProviderAccountCatalogs，并在释放签到锁之后运行，不能重入账号锁。部分领取后失败/验证码同样保留已发生副作用，不伪造 credit。失败仍失败，captcha 要求官方客户端处理，未知报文不得判成功。

目录副作用必须等待此前已开始的目录 flight 收尾，再读取一次变化后的事实，不能仅合并到领取前的旧 flight。公共窗口上限为 100；本地观测只能追加到空余位置，不得挤掉厂商硬限制窗口。

ZCode zai/bigmodel 开启原生签到，code 0 为领取、1003 为已领取、3007 为验证码；相同自然日可由原 30 分钟扫描检查新增赠额批次，保留 requires-action 暂停和重授权隔离。WorkBuddy 国内使用上游活动状态/领取接口，保留零奖励、取消和有界读取。

```mermaid
sequenceDiagram
  participant C as Desktop continuous / 手机 replayable
  participant H as 原 Host 账号 owner
  participant M as 原 catalog / quota / checkin owner
  participant D as 固定 driver / 独立账号 Worker
  participant R as 原 Scheduler / Runner
  C->>H: 原账号命令和请求关联
  H->>M: 合并维护 / 请求前准备
  M->>D: 原账号锁与取消域
  D-->>H: 捕获 CAS 的刷新成功或明确失效
  D-->>M: 带角色的额度或签到 effects
  M->>H: 校验代次后提交
  M->>M: 锁释放后刷新受影响目录
  R->>D: 一份许可的一次模型 POST
  D-->>R: 首次响应，重试归 Runner
  Note over C,R: 两种 delivery 共用原 owner/lease、远端身份和 stale-run 防护
```

## 验收与迁移

先补实际失败回归，再实现。覆盖永久/临时刷新失败与旧代次晚到，Cursor 三类路径及零/缺失/费用单位，Qoder 首次拒绝仅一 POST，WorkBuddy gzip/Messages/effort/跨会话，ZCode 部分领取、批次、验证码、严格 DTO 与目录/额度失效，Antigravity 缓存范围和临时错误。执行真实内嵌 Worker 夹具、原 provider-routing 与 remote-provider 测试，重新生成 Worker 和许可证库存；运行根 typecheck、lint、changed 架构、定向格式及同步检查。

本机 freshness 的远端 SSH 校验失败，不据此宣称已和主仓库同步。已有非 OAuth 改动保留。本轮不修改运行中账号、不调用真实供应商、不提交或发布；夹具通过不能表述为真实账号已验证。

新增可选 effects / provenance 经当前严格共享 DTO 和原远端账号 RPC 往返，旧存储无需迁移。回退旧版程序或混用尚不认识新字段的远端版本时，须一并更新对应 Host/客户端；不能透传任意厂商字段来绕过严格校验。

## 实际验证（2026-10-30）

- 按上述范围固定 12 个已有 OAuth 插件新版本；MiniMax / MiMo 保持当前最新版本，Zen Free 保持原 pin。构建先验证 Git 原字节 SHA-256；移除构建入口中已被新版覆盖的旧图片/schema/prompt 补丁分支，没有接入三个排除渠道。
- 新增回归实际先失败再修复：Codex / Google 永久与暂时刷新拒绝、Cursor 新计费窗口、签到部分成功与同日批次、WorkBuddy 零奖励及过大响应、捕获式轮换误报账号变化、本地观测挤掉硬限制。目录副作用另行验证旧 flight 收尾后再次读取；验证码自动暂停、官方处理后手动重试。
- 根 `pnpm test:provider-routing`：1392/1392，通过，0 失败/取消；完整 plugins 测试 428/428，完整 native 测试 149/149。实际 Worker 覆盖 GLM-5.3-Flash Coding Plan / Start Plan、WorkBuddy Chat gzip 与 Messages、Host session/turn、Qoder 过期续期单 POST、Cline 默认 pin 单 POST、Kiro 搜索循环不启用。
- 原远端 provider / 连接 / 跨 Host 签到测试 20/20，通过；effects 和本地 usage provenance 经原账号 RPC 往返。抽取原 quota context / 等待取消后，账号 context、quota、catalog、checkin owner 定向测试 50/50，通过。
- 根 `pnpm typecheck`、`pnpm lint` 通过；changed 架构 baseline=0、new=0。模块仍为 provider-node、services、shared；未新增跨域实现导入或改变状态所有者。修正原 native parity 夹具中与 HEAD 已有 disabled 模型过滤相冲突的期待，同时保留排序和禁用过滤断言。
- Worker 重现检查 7/7，通过；内嵌代码 2373555 字节，生成 TS 的 SHA-256 为 `b0ac5e4dae21dd67e1f69510f926ab62cef468f2b302c0e950617f6227c350c8`。许可证材料已生成并通过 `readReleaseVerifiedNotices`：3028 个输入、1203 个包版本、29 个复制组件，既有 19 项材料缺口基线保持。
- 人工维护代码和测试 47 个文件，+1600/-239，净增 1361 行；不含原始 vendor、生成 Worker、规格、许可证材料与原有非 OAuth 改动。
- 所有供应商调用使用合成凭据和本地夹具；未执行真实账号 OAuth / GLM 调用、安装包验证、提交或发布。WorkBuddy 的 24 小时数字明确是 LCode 可观察历史，含 cache 一次，不能据此推断厂商固定窗口的准确起点或剩余值。
