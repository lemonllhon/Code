# LCode 2026-11-16：供应商增量与原生发送副本

## 顺序、所有权与范围

先写契约与失败回归，再迁移固定源码和兼容补丁。原 Host 继续拥有账号身份、凭据代次/CAS、额度与 Recovery，原 Runner 授予每次物理派发；插件不能在同一许可中隐式重发模型 POST。Desktop continuous、手机 replayable 仍使用同一 Host，不新增账号库、外部用量库或工具运行时。

升级现有固定插件到已审阅的 `b35d4b35b2446bd929896ddeb58f3cb299e9e2d1`，MiMo 运行时没有增量时保留原 pin。MiniMax 关闭上轮遗留的 CN 账户网络回退与 boosted planQuota：保留真实上游字节与依赖闭包，在构建副本中投影 auth-only，不注册 MiniMax 新搜索、图片、视频、connector 工具，不读取 Magpie plugin-auth.json。模型、账号与额度升级不能默许新付费工具路径。

## 可观察行为

1. MiniMax 国内账号接口仅在未收到 HTTP 响应的网络故障下回退到国内备用域名。401/403、业务拒绝、重定向、超时或取消不重试领取。原有有界读取、reader 关闭、零奖励与 refreshed signIn 反馈保留。M Plan 使用 console 给出的 used/total（24/150 表示 16%），旧接口 weekly_boost_permille 也必须归一化，不截成 100 点。chat 禁用压缩以便逐块流式输出；401 可刷新凭据，但单次许可返回原失败，下一次发送由 Runner 决定。
2. Kiro 新模型倍率、overage 窗口、区域 pin 与粘贴导入沿原渠道；推理签名/作用域由升级包保留。迁移新 send closure 后，429 保留原正文与 Retry-After，403 不内部重发；区域额度事实可以学习，但当前许可不能切区域重发。
3. WorkBuddy 企业地址/导入/模型与套餐事实来自原供应商；国内/国际、个人/企业 uid 不混用。保留 desktop 身份漂移拒绝、零奖励、异步 gzip 与原 Host turn。构建副本禁新增增长事件及 /v2/report 自动遥测，消费正文不产生隐藏报告请求。
4. ZCode gift-only 仅列真实余额允许的模型，计划查询失败不静默转付费；保留未来 Start 空目录、稳定 gift ID、签到 effects、显式免费优先。新 Start 并发队列与 requeue 不能绕过原 Runner 的单次许可。
5. 其余既有供应商采用原包的信用额度、工具分片/ID、签名、目录、流式超时修复；不扩展 registry 外的服务。缺 CLI 使用已有依赖诊断，不能笼统显示授权失败。
6. Google 原生工具 schema 发送副本将 array-level 字符串 enum 移到无 enum 的 string items；不得覆盖已有 items enum 或给非 string items 强加枚举。原历史与本地参数校验 schema 不变；不增加模型 POST。Copilot 的通用 object-root 编译继续保留所有 union 分支，不能复制上游有损 union 兜底来换取 200。
7. 额度事实观察属于单次 Worker 操作：插件改用有界 reader 消费时也必须收到已消费 JSON 的布尔结果。CN 原域名失败后备用域名成功，恢复同一 membership 组件；不能把国际站或任意域名合并。只观察原流、不 clone/tee，不持有超过既有 2 MiB 上限的数据；取消/超限/迟到结果不能制造成功。固定依赖还包含 MiniMax 模块引用的静态 JSON，虽未进入 auth-only Worker，也必须留存原字节/哈希。

MiniMax signin/claim 属于有副作用的领取：网络失败可能发生在执行后，不能据“没收到 HTTP”推定未执行；该端点也不得换域名重复领取。reader 已完成后重复 read 不覆盖成功；未完成就 cancel/release 必须记录未完整读取。

## 验收

先行回归覆盖 MiniMax 150%/boost、网络回退与 HTTP/取消不回退、无媒体目录、单次 401、WorkBuddy 无遥测、Google array enum 及原 schema 不变。升级后运行所有 plugin/native 测试、真实 Worker/SDK/Runner 单次派发矩阵、远端账号往返与 UI 授权诊断；运行根 typecheck/lint/fmt、架构、Worker 重现、许可与 index/HEAD release-input 检查。任何失败先定位并修复，不能用放宽断言/重试换绿。实际结果写入本轮记录。

真实账号/线上推理、旧安装包升级单列验证范围。本轮没有凭据写入、付费推理、推送或发布授权。
