# OAuth 增量升级与公共机制：2026-11-02

## 来源与产品规则

审阅来源固定 Magpie `541102eba26084476d7a2feba09b66279ef2af0b`、plugins `53d48137437a6793b798ae26ffab0c0e1d84851a`；范围和逐项处置见 `upstream-absorption-2026-11-02.md`。

1. 升级现有成熟 OAuth 插件，保留未变化包的 pin、用户显式模型/推理档位、区域/组织、原 connectionId 和启停。新版的模型输入、工具 schema、Gemini 枚举、套餐/赠额周期和 credits 单位由原严格投影读取，不推测未提供的事实。
2. 原 Host/Runner 是准入、重试与结算唯一入口。WorkBuddy opening/协议回退、Qoder nameless-call 重试、ZCode busy/赠额回退等新版分支在增强路由中仍只能发送一次模型请求；首次失败交回原 Runner。不启用 Devin 后台推理 keepalive、Cursor 外部磁盘 wire trace 或新的跨账号并发池。
3. 原刷新锁与凭据 CAS 保留；读取目录触发的 job token 续期仍通过原授权提交。目录不可读、真实空目录、只返回免费列表与明确失效必须分开，不把任意 401/403 或网络错误一概变成退出登录。
4. 原 Quotas/Recovery 保留独立周期、模型范围、显式计费角色和借记。赠金信息不能挤掉硬限制，cache 未报告不能显示成零命中。包升级带来的新字段逐项归一化，不能透传任意 metadata 或把 hints 当作真实余额。
5. ZCode 的无可领取赠额为 inactive，不是签到失败；显式未来重查时间交给原签到 owner，不新增轮询。已领取、已领取过、验证码和部分成功继续沿用原 effects 失效顺序。领取前启动的旧目录/额度 flight 不能覆盖新事实。
6. Devin Messages 中系统通知与 cache block 边界、工具错误、原消息位置保留；适配只修改请求副本。Grok 不向其上游要求不支持的 Codex encrypted include；Zed 的 effort 与 wire 枚举分别按 SDK 和厂商契约归一化。
7. 公共机制修复必须由当前代码和失败回归证明缺口，覆盖所有受影响现有供应商及 API 对照，不能把某供应商经验全局化。两种客户端交付继续共享原 owner/lease 与事件序列，workspaceIdentity/remoteSessionId/stale run 校验不变。
8. WorkBuddy 已拆分的 Credits/Extra credits 不能再由旧汇总投影覆盖。只要源包数字完整，就保持插件发布的各组数值与角色；源分母或已用缺失时，两组未知而不是伪造零。钱包单独保留。Kiro 的 bonus 按真实源顺序参与数字校正，不能用后一个周期覆盖前一奖励窗口。
9. Copilot 的 Experimental 标签不能覆盖官方模型选择器明确可用的事实：`model_picker_enabled: true` 时按原 capability、endpoint 和 policy 校验发布；未明确可选的 Experimental 仍不暴露。策略未启用的目录项不加入自动回退，显式使用仍走原 policy owner。Magpie 来源为 `021a75762`，不改变账号身份或客户端授权。
10. Copilot 原生适配吸收 plugins `53d4813` 的授权事实：仅 GitHub OAuth token 的交换/账号额度端点明确返回 401 时上报 expired；403、429、断网和模型端点的拒绝不能冒充 OAuth 永久失效。成功的账号额度读取上报 renewed。报告在请求开始时捕获原 Host 的代次 CAS，取消或迟到结果不得覆盖新授权，不新增状态、轮询或模型重发。

```mermaid
sequenceDiagram
  participant R as 原 Runtime / Runner
  participant H as 原 Host / 账号 owner
  participant Q as 原 quota/catalog/checkin/recovery owner
  participant W as 原独立账号 Worker / Native driver
  R->>H: 原 attempt、身份与取消域
  H->>Q: 原请求前准备或维护
  Q->>W: 当前凭据代次的读取
  W-->>Q: 目录/额度/签到安全事实
  Q->>H: 原 CAS、effects 与新鲜度提交
  H->>W: 唯一一次推理派发许可
  W-->>R: 正文/工具/usage 或首次失败
  R->>R: 原预算决定后续 attempt
  Note over R,W: 无隐藏重发/后台模型 keepalive；Desktop continuous 与手机 replayable 保持原链路
```

## 回归与迁移

在新版 pin 前用原生产 Worker 夹具重现差异；必要时增加原生/公共 owner 回归。断言真实请求 body、POST 数、凭据提交、工具配对、usage、错误与取消结果，而不是只检查版本或代码文本。

新 pin 不改变凭据存储 schema，不清空会话或额度债务。兼容补丁须证明新版仍命中；上游已吸收的旧修复收敛，保留 LCode 特有的异步 IO、取消、作用域、单次派发与身份防护。Worker、声明、inventory 与本次提交的共享源码保持一致。
