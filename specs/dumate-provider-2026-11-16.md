# 百度搭子 DuMate 社区插件接入

2026-11-23 再次核对默认分支远端 HEAD：R227BOUT/magpie-dumate 仍为 `1d950b324b971fa162183d8114ce38a9ea411559`，RanceLee233/dumate-rance 仍为 `9d58daa23abd41dac769fa557810757c3c622f37`，两者相对已审阅点均无增量。保留当前采用点和唯一 dumate 渠道，本轮随 AWS Quick 接入复验原回归，不制造版本更新。

## 范围与来源

新增唯一 `dumate` 授权渠道。采用 R227BOUT/magpie-dumate 0.3.0，固定 `1d950b324b971fa162183d8114ce38a9ea411559`；同时完整核对 RanceLee233/dumate-rance 0.3.1，固定 `9d58daa23abd41dac769fa557810757c3c622f37`。后者的跨平台路径、模型导入、持久化与推理修复已进入前者；不注册两个相互覆盖的渠道。保留双方 MIT 归属与来源。只新增此渠道，其他供应商采用点保持原状。

## 行为与所有权

- 三种方式：只读导入本 Host 的 DuMate 桌面登录态；打开百度官方登录页后粘贴完整请求头 Cookie；直接粘贴 Cookie。后两者不依赖客户端或 CLI。桌面文件缺失/损坏给出明确诊断并提示其他方式，不报告缺 CLI。浏览器方式明确说明需要手动复制 Cookie，不冒充自动 OAuth 回调。
- 唯一凭据和账号模型快照 owner 仍为 ProviderAccountService 的已有账号存储。插件 Worker 只保留当前账号的短期 gateway token；不创建 magpie 目录、第二份凭据或全局模型快照。桌面文件只读，所有文件 IO 异步且有大小边界。
- 桌面凭据使用 AES-256-GCM 解密；按激活 profile 选择账号，不能猜多个账号。续用仅接受原账号的新 Cookie；切换账号后要求重新连接，不能自动接管另一个身份。Cookie 失效没有通用 refresh_token，不伪造续期。
- 读取当前账号 `provider.QianfanPersonalQuota.models`，仅接收白名单模型元数据，剥除密钥、headers、endpoint、commands 和 plugins。按真实 API id 去重，显示名与调用 id 分开；保留上下文、输出、模态、工具与推理能力。桌面配置缺失时使用该账号已保存的净化快照，再回退固定包的参考清单；参考清单不承诺账号权限，标记 fallback。不写入或读取其他社区插件快照。
- `deepseek-v41-flash` 保留 none/low/high/max；none 显式关闭思考，low 发送 high，其他模型不套用此映射。模型路径支持的图像按目录声明传递，不能静默替换成文字占位符。
- Cookie 仅用于百度官方控制台，gateway token 仅用于官方 DuMate chat/completions；拒绝其他地址、重定向和本地代理。公共 Worker 负责 Host 网络、取消、凭据代次和一次模型派发，插件无隐藏重发。
- 展示真实积分总额、已用量、余额与到期事实。401/登录页提示重新登录；网络、服务故障保留原账号。签到沿用已有显式/自动开关，读取额度不领取积分，已领取不重复 POST，未见到账不报告领取成功。
- 桌面 continuous 与手机 replayable 均调用原 Host；手机不读取手机文件、不建立新账号存储。

```mermaid
sequenceDiagram
  participant UI as 桌面/手机
  participant Host as 原账号 owner
  participant Worker as dumate Worker
  participant Local as Host 桌面只读文件
  participant Baidu as 百度官方接口
  UI->>Host: 开始授权/刷新目录/调用
  Host->>Worker: 带取消域与账号代次的操作
  Worker->>Local: 异步读取、核对激活身份
  Worker->>Baidu: 校验 Cookie / 换取 gateway token
  Worker->>Host: 提交同账号凭据与净化模型快照
  Host->>Host: 已有代次/CAS 校验，拒绝取消或迟到结果
  Worker->>Baidu: 单次模型 POST，保留工具与流式正文
  Worker-->>Host: 目录/额度/流式结果
  Host-->>UI: 原持续流或快照恢复
```

## 先行回归与验收

先覆盖渠道与三种方法；浏览器/手动 Cookie 的校验、缺关键字段、取消和失效；桌面加密导入、路径、身份切换；账号级模型快照、别名 id、1M/输出/图像/工具/推理元数据及卸载源文件后的恢复；gateway token 交换、单次模型 POST、401/429/重定向、SSE 工具回合及各档位；额度无领取副作用与签到幂等。UI 验证桌面中文、320px 英文的实际授权方法与手动 Cookie 流程。

厂商真实账号未提供，不读取本机真实凭据或执行付费请求；离线 Worker/SDK/Host/UI 与真实百度验证分别报告。验证后自动功能级 commit，不推送、不发布。

## 本轮记录

主仓基线 L-GO / 1c713956，干净。Magpie 与 plugins 已审阅点沿用上一轮 `3b643f3978b209dfba3022fb74ef656962fea5d6` / `b35d4b35b2446bd929896ddeb58f3cb299e9e2d1`，本次不扩大通用升级范围。GitHub git 连接失败后，经 GitHub API 取得上述固定 commit 的归档；未声称 git clone 成功。两个社区仓库的运行模块、参考目录、许可与差异作为本次审阅范围。之前的非 DuMate 遗留项继续保留在原轮次记录。

两源模型参考数据一致，仅主线补充来源说明；路径模块主要增加安全说明，模型/推理语义已合并。最终采用主线五个运行闭包文件与 MIT 原字节，逐文件 SHA-256 锁定；LCode adapter 承接桌面异步 IO、账号隔离净化快照、API id 去重和客户端缺失恢复。构建副本移除 Magpie 全局快照与同步登录读取，保留本地原文件不变。对控制台 401、模型重定向、Cookie 域/请求头隔离、并发取消作有界兼容，不更改其他供应商运行逻辑。

先行回归确实红灯：驱动/本地导入缺失；后续新增 401 回归暴露上游把登录失效当 502，已在原适配边界修复。定向最终 23 项通过，含加密桌面导入、激活身份核对、同账号续用/切换拒绝、跨 Worker 快照恢复、四档推理、图像/工具 SSE、工具结果续轮、参考目录 fallback、取消、401/429/503/302、签到实际入账与不入账。生产 Host + Worker + SDK 的 generate/stream 两种模式同测，删除桌面源文件并重建 Host 后目录与请求仍通过原凭据 owner 恢复。两个请求合计两次模型 POST，UI 从未接收 Cookie/token。

整套路由首次 44 时序 / 1679 功能，功能 1676 通过、3 项暴露新增渠道后的旧注册表/包清单数量与测试 JSON loader；更新准确断言后定向 38 项通过，最终全套结果见下。额外 schema 检查发现上一轮 Qoder 夹具缺少新版必填 `key`（相关原脚本与 Qoder vendor 在本轮前未改变）；补齐夹具字段，保留全部 Git action 完整断言，66 项通过。未放宽上游模型验证。

- 授权/路由 UI 完整 41 项通过，包含本次新增两项；已查看 1280px 中文与 320px 英文截图，Cookie 隐藏输入、说明和操作可见，无页面水平溢出。
- 根 typecheck、lint、fmt:check 通过；architecture 0 violations / 0 baseline / 0 new。
- 生产 Worker 已重建，2613642 bytes；desktop-agent-sync 7 项通过。
- MIT 归属、notices 与 inventory 已更新；许可检查通过，1713 个实装包 / 构建依赖复核 26 项，19 项既有材料债务未增加。没有新增 npm 依赖。

不涉及新的共享 DTO、Host、远端协议或存储 owner。实现源仍为原 provider-node（legacy 非托管），渠道由原服务注册表提供，UI 走原 hook。真实百度账号、长周期 Cookie 有效性、各模型实际权限及百万 token 极限未实测；不能将参考清单或夹具成功记为这些验证通过。已完成到源码与生产 Worker，运行中的旧安装包尚未更新。CLI/自动签到在产品里的实际开关沿用既有契约，不自动领取真实积分。

最终全套路由时序 44 / 功能 1679，合计 1723 项全部通过；此后只补了工具续轮和 fallback 两项测试，最终定向 23 项再次通过，没有改动产品实现。提交快照检查另记。

| 候选                      | 原 owner / 采用方式                             | 处置与证据                                                   |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| 两个社区插件              | 一个 `dumate` Worker，固定主线与 Rance 来源     | 已接入；不运行安装脚本或引入 npm 包                          |
| 跨平台身份与登录          | Host 账号存储 + 异步只读 adapter                | 已落地；激活账号、服务端身份、同账号续用与切换拒绝回归       |
| 模型元数据持久化与真实 id | 账号 grant 的净化 catalog，公开模型由原服务投影 | 已落地；别名、1M/输出/模态、冷恢复、参考 fallback 回归       |
| 额度 / 签到 / 推理        | 上游固定 hook + 公共 Worker                     | 已落地；真实积分事实、单次派发、工具续轮、取消和错误归类回归 |
| 桌面与手机交互            | 原服务 hook 与授权表单                          | 已落地；两种语言、隐藏 Cookie 输入和完整 41 项 UI 回归       |

之前的非 DuMate 遗留项仍在原轮次记录，本次无未实现的 DuMate 接入项；厂商在线验证条件与范围限制见上文。
