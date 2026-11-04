# OAuth 上游吸收：2026-11-04

来源固定 plugins `f7e87877e0692b669a05125d21348178c40d0240`、Magpie `e17b6cefc7b25c19d1e522f9e8a9626bf68912d9`，范围见 [审阅清单](upstream-absorption-2026-11-04-lcode-review.md)。用户已要求实施全部可落地候选；以下是第一批请求正确性的领域契约，其他产品能力分别维护原领域 spec。

## 行为与所有者

1. Qoder 的请求只携带客户端使用的 model_config 字段，并在支持该契约的站点发送 business.model_key。无模型 key 不降为 Auto。企业专属域是该账号的显式授权输入，域、组织及稳定用户事实参与原身份隔离；本机读取发生在所选 Host，不借用 Renderer 路径或其他 Host 的登录。额度保留数值、单位、周期；错误不凭一句文本将普通 400 升为可重试 502。
   原 admission 同时从新旧 grant 推导 uid、组织与域类型/域名的复合身份，保留 connectionId、别名与启停。新域刷新只允许 Host 当前 grant 证明的 openapi origin，不因请求携带 refresh_token 就放开任意域的刷新保活。
2. WorkBuddy 的套餐、赠额、detail-only 赠额及到期事实分别保留。CN/AI 和个人/企业不混合。外部 Magpie 账本不读取；本地估算仍由原 Host usage 提供，仅用于观测，不能制造厂商硬额度。原 quota facts 不可用旧汇总覆盖已拆分的新事实。
3. WorkBuddy/Qoder 仅在请求没有显式 effort 且正数输出预算不超过 1024 时抑制适配器自动加的默认推理。显式配置保持优先，必须思考的模型只降到供应商合法的最低档；普通主任务不受全局阈值改写。
4. Devin Messages 的 thinking、signature、signature_type 按厂商字节回传。流式签名位于对应 thinking block 结束前，原 Privacy owner 继续处理不透明内容；换供应商不能伪造签名。原读流取消、有界读取、异步压缩、空结果检测与单次派发保持。保留 roundtrip 的模型 uid 与发送时刻，避免旧补丁覆盖新版协议事实。
5. CommandCode 的已知 Beam 契约在发送副本中保留历史 reasoning；其他模型不被推广填充。新增 400 学习分支只记录已证明的后续请求兼容事实，不在一次 Runner 许可内发第二次模型 POST。跨模型的原历史不改写。
6. Cursor 目录按完整目录与账号可用模型交集发布，按上下文规格去重，显式 effort/fast 继续由原模型选项承接。旧工具均有结果且出现新的用户轮时，历史可以进入新 Run；不把历史结果再次提交给旧 owner，未完成工具和祖先续接仍保留原门禁。
7. ZCode 使用 3.17.2 的授权、营销领取和提示契约。未来生效的计划允许授权但不发布可执行模型；赠额模型使用 registry 的 wire 名。普通模型的免费优先保持显式启用，Trial 仍是用户显式选择；任何回退必须交给原 Runner 单次准入，不静默更改付费路径。账号/网络拒绝与额度耗尽分开，Worker 的网络 hold 不跨 Host/不同出口扩散。
8. Zed 仅传递 compact_20260112 的 context_management edits，其他 edit 不发；空列表省略。修改结构化请求副本，原历史、组织 CAS 与取消边界不变。

9. MiniMax 优先采用工具加入前的 0.1.9 授权修复。跨站跳转不转发原凭据、不视为登录过期；同站跳转有界。两个 membership 端点都缺失时套餐为未知，继续读取可用 credits，不伪造 Free 或零额度。有界读取、零奖励与原 Host 授权事实保持。搜索和媒体工具有单独契约，不通过授权升级隐式加载。

ZCode 免费优先的赠额收到 HTTP 200 但正文明确 1113/1005 耗尽时，应向原 Runner 交付 429 的同一次失败，不能交付伪成功，也不在 Worker 内改用付费计划重发。
仅未来生效的 Start Plan 用同一次余额读取发布确定的空目录，不能以静态 fallback 虚报模型；生效后沿原刷新目录入口恢复，不增加预读、轮询或第二份计划缓存。

```mermaid
sequenceDiagram
  participant R as 原 Runtime / Runner
  participant H as 原 Host 账号/额度 owner
  participant W as 原每账号 Worker / driver
  R->>H: identity、remoteSessionId、代次与一次 attempt
  H->>W: 原凭据 CAS 和单次许可
  W->>W: 构造请求副本，协议兼容归一化
  W-->>R: 第一次实际 POST 的事件或失败
  R->>H: 原预算决定下一次准入及结算
  Note over R,W: 同一状态事实分别经 Desktop continuous / 手机 replayable 交付
```

## 回归与交付

生成的 Worker 是独立完整 JS 包，启动时使用空 execArgv，不重复加载宿主的 tsx/preload/debug 参数；授权、网络、凭据与清理仍走原 context/transport。用会在目标 Worker 抛错的宿主 preload 证明隔离，原 25 渠道协商 15 秒门槛不放宽。
固定 catalog 按所选渠道初始化 vendor 模块；不能为了列出一个渠道的授权方式而初始化其他无关供应商。源码仍全部随包固定，不下载或发现动态包；ZCode 的同步区域校验继续保留原公共 guard。

先运行新失败回归，再修改 pin/补丁；覆盖正文、工具配对、签名、模型字段、实际 POST 数、零/未知/过期、取消和迟到。生产 Worker 夹具必须实际运行，纯源码匹配不能替代。旧用例随真实契约迁移，不能删除有效断言换绿。

vendor 原字节与许可不手改。精确补丁失配应失败；只在构建副本适配。同步 Worker、notices/inventory 后校验提交快照重现，运行根与受影响 CLI 的 typecheck/lint、格式、架构及路由/远端/定向测试。真实厂商与安装包验收单列，不把夹具成功当线上通过。
