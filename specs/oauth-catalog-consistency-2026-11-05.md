# OAuth 模型目录、客户端版本与身份一致性

> 当前状态：旧 `antigravity` HTTP 渠道已按 [移除规范](./antigravity-http-removal.md) 删除；Gemini CLI 与 `antigravity-cli` 保留（原 `agy-cli`，见 [重命名规范](./antigravity-cli-channel-rename.md)）。下文旧 HTTP 渠道的规则与验证为历史记录。

本轮承接 Antigravity 实际目录差异，并检查现有全部 OAuth 渠道的版本标识、模型名称、能力与账号归属。原 [OAuth 集成](oauth-provider-integration.md)、[稳定身份](native-provider-stable-subject.md) 和 [授权准备](oauth-authorization-readiness-2026-11-04.md) 契约继续适用。

## 产品规则与唯一所有者

1. Antigravity 的目录和推理请求使用同一个 driver 所有的客户端版本。通过官方 updater 的公开 manifest 发现版本，公共请求不携带用户凭据；版本验证、有界读取、超时、刷新间隔、单飞和取消由 driver 内版本读取器负责。不添加 Host 轮询或第二份账号状态，不依赖额外安装 CLI。正常版本缓存六小时；失败保留最近成功值并缩短重查间隔，无成功值时使用本轮已验证的兼容版本。版本发现失败不被误报为授权失败；取消和 dispose 不继续发送账号业务请求。Gemini CLI 保持独立标识。
2. Google 原始目录是账号可用模型、上下文、输出和视觉能力的事实来源。过滤 disabled/internal 后再规范化和归并；保留真实 wire ID，不把旧 Gemini 2.5 的错误 displayName 当作 Gemini 3.5。仅在另一实际模型正确对应这个名称或 vendor enum 证明名称与 ID 冲突时校正；不能把正常品牌名、同模型多个推理档位或未来未知模型任意重命名。未知模型保留服务器名称，缺失名称才使用可证明的公共目录名称或真实 ID。
3. 能力在具体供应商 adapter 内补齐：Antigravity 允许按明确家族规则补 reasoning，保留 Google 给出的 limits/images；不能拿 Anthropic 直连的上下文覆盖 Google 数值。GPT-OSS、Claude thinking、Gemini 3 Flash / Flash Lite / Flash Image 的合法档位须与实际请求编码一致；minimal 不能显示后实际发成 high，能力不能只改 UI。厂商启用 Gemini 4 后，同一个 Google wire helper 发送 thinkingLevel 而非不支持的 thinkingBudget；disabled 模型依然不发布。
4. 其他 OAuth 使用原 registry/driver/worker 目录入口。逐个检查支持的方法、CLI 前置依赖、身份来源、版本标识、目录来源和能力覆盖；缺失公共元数据不等于供应商明确禁止能力，显式禁用则不能被公共兜底覆盖。仅修复可复现缺陷，不把静态模型目录或本地推理统计当作厂商可用性证明，不扩大到新增供应商。
5. `ProviderAccounts` / `ProviderAccountStorage` 继续是凭据、稳定身份和已接受目录的唯一 owner。账号目录按原 grant / generation 提交，失败保留最近成功目录但不得伪称新鲜；删除、重登、跨 Host 和迟到结果仍经过原 CAS。不同 subject 不因邮箱别名、project 相同或相同显示名合并。
6. 账号身份差异用当前 grant、历史本地证据和 Google 已授权身份端点逐项验证。诊断和提交不包含 token、邮箱、subject、project 或真实用户内容；不自动把 Magpie 凭据导入 LCode，不切换账号。网络证据不够时明确保留未知，不能靠改写身份字段使目录看起来一致。
7. Qoder 国际版签到依赖其原生设备身份 runtime；缺少依赖映射为既有 `dependency_required`，不能显示为账号不符合活动资格，也不伪造设备身份。有 runtime 时仍保留原厂商活动期限；Qoder CN 的可选 runtime 规则保持独立。Claude thinking 的预算不得达到或超过本次输出上限，小输出请求不能通过非法预算制造供应商 400。

GPT-OSS 与不带 thinking/档位 wire ID 的 Claude 在 Code Assist 上没有可发送的 thinkingConfig 控制。保留实际推理能力，不复制其他客户端的无效档位选择器；真实 low/medium/high wire ID 家族仍按目录归并和选择。

Google 目录的 inputModalities 只发布本 Messages→Code Assist adapter 已实现的 text/image；images 以账号目录为准，不能从公开模型的一般能力继承本 adapter 无法编码的 audio/video/PDF 输入。

插件的 SDK 输入能力按字段覆盖旧 modalities；未声明字段继承原值，没有原值时保留文本默认。公开 images 与 inputModalities 从同一次投影派生，防止图片已禁用却仍被 Host 的 modalities 优先路径重新启用。

Gemini 4 不接受显式 thinking budget；这种手工请求在 wire 编码前返回要求选择 low/medium/high 的错误，不静默放宽用户预算或发出必然失败的模型 POST。

## 接口、事件与取消

现有 `AuthDriver.models/modelCatalog/fetch/quota` 和 `AuthDriverContext.read/write` 保持公开契约。版本读取只属于 Google driver 的网络适配，不新增 RPC 或 UI 状态。已发现版本及进行中的读取均随 driver 生命周期释放；单个 caller 取消不能使其他 caller 丢失可复用的版本发现结果，已取消 caller 不进入后续业务请求。

```mermaid
sequenceDiagram
    participant H as 原 Host 账号 owner / CAS
    participant D as 所选 OAuth driver
    participant V as driver 版本读取器
    participant G as 厂商目录
    participant N as adapter 名称与能力规范化
    H->>D: 原 connection / grant / generation / signal
    D->>V: 无用户凭据的版本读取（单飞、有界）
    V-->>D: 新版本或最近成功版本
    D->>G: 所选账号的目录请求
    G-->>D: 当前 wire ID / limits / disabled / names
    D->>N: 规范名称、能力与档位映射
    N-->>H: 原 modelCatalog 返回值
    H->>H: 原代次校验后接受，失败不覆盖旧目录
    Note over H,N: Desktop continuous 与手机 replayable 复用同一 owner，不改变交付语义
```

## 先行回归与验收

- 同一有效 grant 的目录和推理都带发现的新版本；manifest 请求不带 Authorization；并发首次读取只访问一次；失败、非法/过大 manifest、caller 取消和 dispose 有界；Gemini 不请求 Hub manifest。
- 同一原始目录中 Gemini 2.5 flash/lite 与真正 Gemini 3.5 可区分，正常名称和同家族档位不被误改，未知模型和 disabled 规则保持。
- 原始 Gemini 3.8 low/medium/high 归并为一个可选模型，按所选 effort 发正确 wire ID，tiered 名称和能力承接原家族；目录不得触发额外推理 POST。
- GPT-OSS、Claude thinking、Gemini Flash / Lite / Image 的展示档位与实际 thinkingConfig 编码一致；Google limits/images 优先；Gemini CLI 与 Antigravity 的差异分别验证。
- 其他现有 OAuth 全渠道记录审阅结果，并用原生 / 生产 Worker 夹具验证受影响能力、身份、CLI 前置依赖、取消、冷恢复和错误语义；不能以未授权真实登录替代夹具，也不把夹具写成线上验证。
- 保持稳定 subject、重登/删除/迟到提交和远端身份边界。真实账号调查不写个人数据或凭据。
- 安装锁定依赖后实际执行定向回归、受影响全套、根 typecheck/lint/格式/架构及必要生成物验证。通过后仅提交本任务文件；不推送、不发布。
