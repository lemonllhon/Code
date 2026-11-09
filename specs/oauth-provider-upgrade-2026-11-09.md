# OAuth 增量吸收与 LCode 请求正确性：2026-11-09

承接 [11-05 目录契约](oauth-catalog-consistency-2026-11-05.md) 与 [11-04 实施记录](upstream-absorption-2026-11-04-implementation.md)。本轮固定 Magpie `8935abcf5482868a58212a1b416b8088aef2b2d5` 和 plugins `f379bf907cc2226b9b04bfc1e33482fd64a0e619`；不导入上游网关、账号库或独立 Agent。

## 产品规则与原 owner

1. Cline 不默认发送供应商已经拒绝的 providerOptions 路由 pin。显式用户配置的拒绝保留为同一次失败；不悄悄去 pin 重发。上游已删除旧重发时删除对应本地补丁，不能重复注入。
2. Grok 非令牌撤销的临时 401 不注销健康授权。流在首字节前断开应交付同一次可恢复失败，由原 Runner 决定下一次派发；不在插件内部隐藏第二个模型 POST。
3. Kiro 沿原 driver 支持账号当前的区域、overage 与 CreateResponse 实验分支，签名与思考内容不丢失。厂商 Retry-After 传给原 Recovery；账户限额与瞬时请求节流分开。识别当前区域耗尽时，保留原 driver 的区域学习供下一次准入使用，但不在本次许可里改区域重发。仍禁止插件内 hosted-search 多轮和隐式重发。
4. Cursor 保留每步用量与工具批次 checkpoint 时序；Qoder 按模型上限封顶输出并保留排队的原始失败事实；Devin 跨模型 reasoning 仅在发送副本中适配，签名/UID/取消不退化；Zed 的线程/提示标识沿原任务关联传递。
5. WorkBuddy 使用厂商模型输出上限，保留用户词句与路径中的 DSH 等文本。套餐/赠额按真实可消费关系归并，不能误拦尚有可用赠额的账号，也不能把计费不兼容窗口互相抵消。Trae 的真实零/未知缓存语义、冷恢复 session ID 和签到依赖保持账号隔离。
6. ZCode 礼赠账号只发布获准的模型；领取前安全校验明确归为 captcha，不在后台反复领取。忙碌与短暂节流不制造持久 quota rest；上游内部 busy hold/重发不能夺取 Host 的在途请求和准入所有权。免费优先继续显式启用，禁止暗中改成付费回退。未来计划、模型级耗尽、稳定赠额资源和 check-in effects 的既有契约保持。
7. Factory、MiMo 与 Zen Free 的已证明小修复沿原 adapter 吸收，Zen 的工具名与结果双向一致；不新增供应商、安装运行时、连接外部服务或启用额外工具权限。MiniMax 独立媒体工具仍须自己的端点、授权、费用与取消验收，不能借升级授权捆绑接入。
8. Google Code Assist 的工具 schema 去除 vendor 不接受的空 enum 值；真实图片的 URL-safe/无 padding Base64 在发送副本中转为标准编码，保留原历史、工具配对和签名。不能把所有普通文本或不透明字符串当作图片重写。

## 状态、接口与验证边界

公开 AuthDriver/DTO、ProviderAccounts/Storage、CommandInbox、Host owner/lease、workspaceIdentity、remoteSessionId 和 generation/CAS 不改变。临时 SDK/Worker 状态不成为第二份已接受任务、凭据或 quota 真相。原发送副本与历史分离；网络与文件 IO 异步，错误不泄露凭据。

```mermaid
sequenceDiagram
    participant R as 原 Runner / 预算
    participant H as 原 Host 账号与 Recovery owner
    participant W as 固定 driver / 每账号 Worker
    participant P as 供应商
    R->>H: workspaceIdentity / remoteSessionId / 一次 attempt
    H->>W: 原 grant、generation、取消信号
    W->>W: 构造发送副本、能力和 schema 适配
    W->>P: 一次实际模型 POST
    P-->>W: 正文、工具、用量或限流/忙碌
    W-->>H: 同一次结果、原错误与安全恢复事实
    H->>H: 原 CAS / owner 校验与结算
    H-->>R: 由原策略决定下一次准入
    Note over R,H: 桌面 continuous 与手机 replayable 仍共享同一事实 owner
```

## 验收

先补真实字段/正文/工具/POST 数回归，再修改 pin 与精确补丁。包括 Cline 无默认 pin、Grok 401 不误注销/首字节失败单 POST、Kiro 区域与限流/实验协议、ZCode 礼赠模型与 busy 不休眠、WorkBuddy 输出上限与路径文本、Trae 冷恢复、Qoder 输出上限、Cursor checkpoint/usage、Devin reasoning、Zen 工具名、Google schema 与图片规范化。

保留原完整 native/Worker、Host/SDK/Runner、远端、取消/重登/删除/CAS 回归，纳入标准测试入口。根 typecheck/lint/格式/架构、Worker 重现、notices 和提交快照必须实际验证；未做真实厂商付费推理或安装包验收时单列，不把夹具写成线上成功。不推送、不发布。
