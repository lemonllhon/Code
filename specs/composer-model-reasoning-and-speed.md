# Composer 模型推理与速度控制

## 产品规则

1. 首页 Composer 按模型目录展示推理档位与速度选项。自定义中转按其选择的 API 类型继承速度请求映射，不能另建一套 UI 状态；兼容某个协议不代表官方端点支持该协议原厂的快速服务。
2. 模型注册表拥有推理能力。已知模型使用精确规则；没有精确规则的模型使用通用档位 `disabled`、`low`、`medium`、`high`、`xhigh`，不能退化成只有“开启/关闭”。已知不支持关闭的模型可以由精确规则移除 `disabled`。
3. 速度是统一模型选项。`standard`、`default` 与 `fast` 分别显示为「标准」「默认」「快速」。运行时及工作流主动选模使用目录首档；新会话 Composer 优先使用有效的目录 `speed.defaultValue`，否则使用目录最高档。
4. 速度必须真实进入请求，不能只保存 UI 状态：
   - Anthropic Messages 把 `fast` 映射为请求体 `speed: "fast"`，并发送 `anthropic-beta: fast-mode-2026-02-01`；`standard` 不添加速度字段，保持兼容端点的默认行为。
   - OpenAI Chat Completions 与 Responses 把 `fast` 映射为 `service_tier: "priority"`。xAI、Gemini OpenAI 兼容接口和使用相同 API 类型的自定义中转复用该映射。
   - Groq 官方 Chat Completions 仅为 `openai/gpt-oss-120b`、`openai/gpt-oss-20b`、`llama-3.3-70b-versatile` 开放快速档，映射为 `service_tier: "performance"`，不能发送 OpenAI 的 `priority`。账号需开通 Enterprise Performance，未缓存上下文须小于 8192 tokens；不满足时保留服务端错误，不擅自改为 `auto`。OpenAI 官方微调模型（`ft:` 前缀）只开放标准档。
   - 标准档清除 SDK/调用者残留的速度字段；OpenAI 官方端点显式发送 `service_tier: "default"`，避免项目默认快速档覆盖会话选择。自定义中转仍省略字段以兼容既有端点。
   - Anthropic 官方端点只为当前支持 Fast mode 的 Opus 4.8、5、5.5（含日期后缀）开放快速档；其他模型只声明标准档。Z.ai、BigModel、Moonshot、MiniMax、DeepSeek、Qwen、MiMo 的内置官方端点未声明本项目可用的同模型快速请求参数，只声明标准档，不发送 Anthropic Fast mode beta。自定义中转保留原有可选档位，不根据展示名称或第三方域名猜测其权限。
5. 目录已知不支持的速度在网络前使用正常默认。已经发送快速档时，**严禁主动降档重试或自动修改用户的会话/草稿速度选择**。若上游以 HTTP 400/422 明确拒绝 `service_tier` / Anthropic `speed`，或使用高速档位期间发生断流、超时、空完成、服务端错误等导致请求中断/终态失败，Runner 保留用户所选档位并输出结构化 `ErrorAttribution.speedFailure` 归因事实，由 UI 明确提示用户自行切换为默认/标准档位后重试。未知兼容接口的成功回包若服务端自行降档，仍继续按第 13 条仅记诊断日志、不自动改写选择。
6. 新会话 Composer 初始化或主动选模时，推理使用该模型声明顺序的最后一项，速度按第 3 条选择。最近一次提交只决定新任务的模型身份，不继承上一任务的推理档位和速度；当前新任务草稿内用户明确改选的档位保持到提交，不被重渲染或恢复覆盖。切换模型后，旧模型不支持的推理或速度值不得泄漏到新模型。
7. Composer 草稿是下一次提交选择的唯一 UI 所有者。提交时冻结完整 `ModelSelection`，其中 `reasoningLevel` 与 `speed` 一起进入命令、队列、运行时和会话持久化；滚动、重渲染和预热投影不得重置它们。
8. 未来执行按模型注册表解析速度：有能力则保留支持的档位或同档别名；缺失 / 不支持时使用目标的标准、默认或目录首档；没有速度能力时移除速度字段，正常请求。思考档位、模型和账号继续按原严格规则校验。已有持久记录和已冻结执行不回写；下一次提交才采用当前能力解析结果。
9. 旧字符串选模型命令表示主动选择新模型，应按目标模型补齐默认推理与标准速度；结构化 `createSession.config.modelSelection` 的有效档位原样保留，失效速度依第 8 条解析。`ModelSelected` 发布运行时实际生效的完整选择，不能把速度从投影中丢掉。
10. 子代理继承父模型时保留父模型速度。工作流的模型引用是主动选择，提交后从当前模型目录补齐目标模型的标准速度；历史选择的缺失字段仍按第 8 条处理。
11. 草稿改选触发 Host 有效选择重新读取期间，同一目标的独立模型目录读取继续供工具条展示推理和速度菜单；不得拿旧输入的有效选择覆盖新草稿。目标工作区或服务变更时目录读取须重新绑定，提交仍需等待当前输入的有效选择确认。读失败时保留草稿和可见控件，但阻止未经校验的提交。
12. Composer 模型触发器在同一行显示 provider 与 model。空间充足时应展示完整名称；空间不足时由工具条布局投影依次隐藏 provider、约束 model 宽度，最后退化为模型图标，不能通过换行增加工具条高度。系统“减少动态效果”设置只关闭滚动动画，不得改变标签几何或截断策略。

13. 选择快速仅代表请求意图。每个物理请求由 Adapter 观察响应：OpenAI/兼容接口读取 `service_tier`（Responses SSE 读取 `response.service_tier`），Anthropic 读取 `usage.speed`（包括 SSE `message.usage.speed`）。记录 `confirmed`、`downgraded`、`unconfirmed`，缺失字段不能判定快速已生效，也不能凭耗时猜测。服务端降档或缺失回传时保留成功输出，不自动重发收费请求、不改写用户选择。
14. 速度诊断记录到现有请求完成日志，携带既有 request/trace/session 标识、选择档位、实际发送字段和回传档位；不记录正文、密钥或端点。Composer 菜单继续表示请求档位，不表示响应确认结果。本次不新增持久化字段或协议事件。
15. Composer 思考入口使用离散滑块浮层，档位仍来自同一模型目录，交互、主题、状态边界及验收见 [Composer 思考档位滑块](composer-thought-slider.md)。快捷键继续按目录顺序循环；自动化、子代理及工作流配置保留既有选择控件。
16. OAuth 账号模型目录提供有效的默认与速度参数映射。账号未声明额外服务档位时发布「默认 / 快速」，并让「默认」作为首次选中该模型时的初始档位。「默认」省略速度字段；主动选「快速」时，OpenAI Chat Completions 和 Responses 发送 `service_tier: "priority"`，Anthropic Messages 发送 `speed: "fast"`。账号声明其他档位时仍使用原始值及既有请求映射。Codex 传输保留 `fast`、`priority`、`ultrafast`。可选择的快速档表示请求意图，实际支持情况以网关响应为准。
17. 新建和已有会话的输入框、设置的默认配置和项目配置共用目录与速度文案。无速度能力的历史目录仍兼容显示「默认」单项，提交省略 `speed`。已知官方仅支持标准时展示标准，自定义兼容接口保留标准与快速。任何失败或重试均不得自动改写当前会话或草稿的速度档位；仅在用户主动点击切换按钮或手动调整速度菜单时才更新选择。已经接纳的队列、其他会话和后台请求保持各自的执行档位。
18. 子智能体默认完整继承主会话；显式模板只指定模型 / 思考但未指定速度时，未来启动从主会话实际选择继承速度。`fast` / `priority`、`standard` / `default` 是同档别名；目标不支持该档时按第 8 条正常请求，不报速度错误、不改模型或账号。显式且受支持的速度在覆盖状态及 Markdown 中完整保存，编辑思考或提示词不得丢失；本次不新增子智能体速度配置控件，不写回历史执行。
19. OAuth 目录新增速度后，旧会话恢复与远端默认配置校验都先解析速度，再严格检查模型与推理选项。运行时绑定解析后的选择，保留原会话的保存意图和远端配置记录。缺失推理档、模型失效等仍按原校验处理。

### OpenAI 模型目录的速度档位（2026-12-11）

- API 供应商使用 `/models` 返回的 `supported_service_tiers`。账号供应商 OpenAI Codex、ChatGPT API 从各自目录读取 `service_tiers`（字符串或 `{ id }`）以及 `additional_speed_tiers`；兼容 `supported_service_tiers`。按供应商与准确模型 ID 归属，通用语义不依赖 GPT 版本名单。只接收协议已定义的额外档位；`fast` 和 `priority` 同义时只显示一项，`ultrafast` 单独显示。
- API 同步探测成功后，通过现有 Provider 设置事务存储明确声明的速度配置，已有模型随启用事务更新。目录缺失或无法识别能力时保持原规则。目录档位默认选择「默认」，显式发送 `service_tier: "default"`，以便覆盖网关的默认加速设置。用户改选时按目录发送 `fast`、`priority`、`ultrafast` 或 `flex`。账号目录沿用账号投影与默认映射，Codex 保留明确支持的额外档位。
- 用户的推理、上下文、输出和规则模式由现有配置所有者管理。目录速度是系统字段，模型草稿保存保留它。启停、删除、重新加入、关闭和迟到响应沿用原事务边界。未选中或探测失败的模型不写入速度配置。
- 会话菜单共用既有 `ModelSelection.options.speed`，按目录显示「默认」「快速」「极速」「弹性」，既有任务重新读取目录后即可选择。历史记录兼容缺失档位，已经接纳的请求沿用冻结选择。桌面连续链路与手机恢复链路共用 Runtime 所有者与现有投影，无新增会话协议、额外派发或独立缓存。

```text
API 目录 → 同步快照 → 原临时探测 → 原 Provider 写队列 → Personal Model Rules ─┐
OAuth 目录 → 账号目录 owner → Account Model Rules ──────────────────────────┴→ Registry
  → Composer 档位选择 → 提交时冻结 ModelSelection → Runtime → Option Map → 请求字段
```

验收覆盖未知模型目录档位、已有模型同步、默认档和极速的实际出站字段、手动规则保留、缺少档位的旧目录，以及已存在会话的桌面和手机菜单。

### 自定义 API 兼容档位（2026-12-11）

安装包和 Active 内置配置独立更新。已配置的自定义 OpenAI API 可能同时缺少目录档位和内置速度规则（例如较新的 Active 配置完全省略 `speed`）。模型配置解析对未指定模板的个人 API Key 供应商，在 `openai-chat-completions` 或 `openai-responses` 且合并后 `speed` 缺失时提供「默认 / 快速」。缺省用「默认」，省略 `service_tier`；使用者主动选择「快速」才发送 `service_tier: "priority"`。该能力表示请求意图，明确拒绝时沿用 Runner 已有降档语义。显式关闭（`speed: null`）、站点限制、目录声明和个人规则优先。OAuth、其他协议及模板仍沿各自能力解析，不推断极速或弹性能力。

```text
Active Built-in + 个人规则 → Provider 模型解析 → 缺失时补协议兼容速度
    → Registry / Settings 预览 / 临时探测 → 已有 Composer 选择 → 原 Runtime / Option Map
```

已有模型读取当前规则即可获得菜单。无迁移、写盘、目录请求或协议改动。桌面实时链路和手机重放由相同 Registry 能力投影驱动。验收模拟较新 Active 无速度规则、既有个人模型无 speed，覆盖新旧会话、原始 wire 请求、显式禁用和目录覆盖。

### 禁止主动降档与高速档位失败提示（2026-12-11）

用户明确要求**绝不主动降档**：无论上游拒绝高速参数还是高速档位导致请求中断、超时、断流或终态失败，系统都不得静默切换到默认档重试，也不得自动覆盖 Composer 中的速度选择；仅在错误横幅明确提示用户更换默认/标准档位（并可由用户主动点击手动切换）。

- **Adapter 唯一归因**：当物理请求实际发出了高速档位（`fast` / `priority` / `performance` / `ultrafast`）且该模型存在对应的默认/标准档位（`default` / `standard` / `on_demand`）时：
  1. 收到 HTTP 400/422 明确拒绝 `service_tier` / `speed` 参数：不再触发默认档重发，直接以原错误终态失败，并在 `ErrorAttribution.speedFailure` 写入 `{ requestedSpeed, suggestedSpeed, cause: "rejected" }`。
  2. 发生非取消、非凭据缺失、非余额不足的终态中断或请求失败（如断流、流空闲超时、连接超时、网络故障、空完成耗尽、5xx / 429 或流内错误）：常规网络重试严格沿用用户所选高速档位；若终态仍失败，写入 `{ requestedSpeed, suggestedSpeed, cause: "interrupted" }`。
- **单一事实与双端一致**：`ErrorAttribution.speedFailure` 由 `errorAttributionSchema`（`z.strictObject` + 闭集枚举）严格校验，随 `TurnError` 经 `snapshot.control.lastError.attribution` 同时驱动桌面端 `desktop-continuous` 实时链路与手机端 `web-remote-replayable` 恢复快照及冷恢复水合，不新增独立业务队列或草稿自动覆写。协议层 `sessionConfigStateSchema.speedFallback` 仅保留可选反序列化兼容，Runtime 不再写入、Composer 不再自动应用。
- **UI 提示与纯手动切换**：`ChatErrorBanner` 消费 `error.attribution?.speedFailure` 显示本地化提示（区分「不支持高速档」与「高速档期间中断/失败」），在详情/复制/反馈中完整保留原始上游错误与 `speedFailure.*` 事实；若当前草稿仍指向该高速档位且存在 `onSelectSpeed`，提供手动「切换为默认/标准档位」按钮，仅由用户显式点击触发既有 `onSelectSpeed` 单一路径。

```text
用户选择高速档位 → Runtime 冻结 ModelSelection → Adapter 按原高速档位发送（禁止降档重试）
  ├─ 上游拒绝速度参数 (400/422) ──→ 直接终态失败 + attribution.speedFailure(cause="rejected")
  └─ 高速期间中断/超时/耗尽重试 ──→ 终态失败 + attribution.speedFailure(cause="interrupted")
        ↓
  Core ErrorPayload → Bootstrap onTurnError → snapshot.control.lastError.attribution
        ├── Desktop (desktop-continuous) ──┐
        └── Mobile (web-remote-replayable) ┴→ ChatErrorBanner 提示更换默认档位（草稿保持原档，用户手动切换）
```

验收覆盖：三种协议拒绝快速参数仅发出 1 次请求、不降档且携带 `cause="rejected"`；高速档流中断/超时/5xx 终态携带 `cause="interrupted"` 且重试不降档；取消与鉴权错误不误标 `speedFailure`；协议严格拒绝非法枚举/多余字段；桌面连续与手机重放均保留 `lastError.attribution.speedFailure`；Composer 不消费旧 `speedFallback` 自动覆写；`ChatErrorBanner` 展示双语提示并在用户手动点击时切至默认档。

### 快速档拒绝与成功回退（2026-12-11，已由上方“禁止主动降档”规则取代）

明确声明没有额外服务档位的 OpenAI API 和 OpenAI OAuth 目录模型仅展示默认档。目录没有提供速度信息时，可沿用兼容配置的手动快速尝试。全局和项目配置使用同一模型目录显示档位，推理 `default` 使用本地化「默认」。

Runner 已发出快速参数，且收到 HTTP 400/422 的明确参数拒绝时，在有效输出前用模型的标准或默认档重试一次。可识别声明速度字段的结构化参数拒绝，以及明确表示不支持快速参数的消息。鉴权、额度、网络、普通请求错误及已产生输出的流式失败使用原错误处理。默认档成功完成后才发布档位变更。默认档请求也失败或取消时，保留界面原选择和请求错误。持续转发和重放恢复消费同一个会话投影，已接纳的队列保留提交选择。

```text
API / OAuth 模型目录 → Registry → 全局、项目配置与 Composer
Composer → 会话 Runtime → Runner 快速请求
    → 上游明确拒绝速度参数 → Runner 原逻辑请求以内用默认档重试
        → 正常完成 → 当前主轮次投影 → 同模型 Composer 草稿更新
        → 失败或取消 → 原错误处理
```

验收覆盖显式默认档目录、未知能力目录、拒绝快速后默认成功、默认失败、其他会话及过期事件隔离，以及桌面连续和手机重放。

### 速度修复的单一路径（2026-10-26）

```mermaid
sequenceDiagram
    participant A as OAuth模型目录 / API已有规则
    participant R as Provider Registry
    participant D as Composer草稿
    participant C as 会话Runtime
    participant T as 子智能体显式模板
    participant P as 原ModelSelectionFacade
    participant W as 原Adapter与传输
    A->>R: 当前模型能力及原Option Map
    R-->>D: 统一提供可选档位和初始速度
    D->>C: 提交冻结完整选择
    T->>C: 子任务模型意图（可省略速度）
    C->>P: 按原账号规则解析，缺失速度才继承父选择
    P-->>C: 目标模型已校验的选择或原失败
    C->>W: 按用户选择发起请求
    opt 输出前收到明确的 HTTP 档位拒绝
        W->>W: 结算旧尝试并按已有默认档重新准入
        W-->>C: 重试事件携带被拒绝档位和实际回退档位
        C-->>D: 会话投影同步，匹配的草稿更新一次
    end
    W-->>C: 输出或最终错误及实际速度诊断
```

验收覆盖 Desktop continuous 和手机 replayable 投影、OAuth 目录空档与默认单档、三种协议的快速请求字段、原始档位映射与 Codex 最终请求、API 官方限制和自定义映射。使用合成 HTTP 和 SSE 验证拒绝后的回退、父模型继承、显式模板缺速、独立速度保留、账号错误及跨会话隔离。

2026-11-27 修复账号未声明额外服务档位时只有「默认」的问题。账号目录保留手动选快的入口，首次选模用默认速度，明确拒绝后复用 Runner 回退和 Composer 草稿同步。

最终验证（2026-10-26）：`pnpm test:provider-routing` 953 项通过；主会话与子智能体浏览器测试 24 项通过，含桌面 / 窄屏、已有会话失效速度正常提交、无能力不显示、覆盖配置与提示词编辑保留速度。根目录和 CLI 的 typecheck、lint 均无错误；CLI lint 保留既有 `src/tool/registry.ts:161` 的一条告警。架构检查 0 violations / 0 baseline / 0 new。未使用真实账号发起模型测速，未验证实际加速倍率或 macOS / Linux 安装包。

## 所有者与接口

- Built-in Provider Config 拥有推理与速度 Option Specs，以及按 API 类型定义的 Option Map。
- Provider Registry 发布完整、只读的模型 Option Specs，并校验 `ModelSelection.options`。
- Composer draft 拥有用户尚未提交的 `reasoningLevel` 与 `speed`。
- 最近提交偏好仍保存完整的 `ModelSelection.options` 供审计和恢复。新任务只用模型身份按目录初始化档位。草稿记录是否由用户显式改选，避免旧版已初始化的空 Root 草稿覆盖目录初始档。
- ModelSelectionService 拥有模型目录和有效选择；Renderer 通过无输入目录读取作展示，通过带草稿输入的读取校验，前者不能当作提交已校验的凭据。
- Composer 工具条的 DOM fit 投影只拥有可见密度（provider 是否隐藏、model 最大宽度、图标降级）；它不拥有模型选择，也不能改写 Composer draft。
- Agent runtime 拥有已接受的会话 `ModelSelection`；Model Adapter 只消费冻结后的 Option 值并把映射结果合并到请求体。
- Runner 以 `model_retry_scheduled` 发布重试进度，并在默认档请求成功完成时通过 `model_request_completed.speedFallback` 发布回退结果。V4 会话投影通过可选 `config.speedFallback` 保存当前主轮次的成功回退事实，桌面连续帧和手机重放快照消费同一投影。缺失轮次或模型身份、已经过期的轮次、非主会话辅助请求不更新档位。投影以事件 ID 标识事实，同轮同模型同档位的重复回退合并为一次。
- Composer 按当前 workspace、session 和快照事件 ID 消费一次回退，只替换相同模型草稿中仍匹配被拒绝档位的 `speed`；保留推理、文本和权限。草稿将已处理的 ID 与速度一起保存，重连、重挂载或同轮重复回退不覆盖之后的手动选择。跨进程冷启动缺失回退事实时沿用本地草稿，旧 Host 快照及历史草稿可兼容读取。
- 公共接口为 `ModelSelection.options.speed?: string` 与可选的 `ModelOptionSpecs.speed`。目录可用 `speed.defaultValue` 指定新草稿和主动选模的初始档位，仅接受 `values` 中的值。旧配置和快照可省略该字段。

## 状态与事件顺序

```text
Built-in/API-type rules
          -> Provider Registry (reasoning + speed specs)
          -> Composer draft 选择 reasoningLevel / speed
          -> 用户改选时按 draft 输入重读 Host View（等待期间沿用同目标目录展示控件）
          -> Submission 冻结完整 ModelSelection
          -> Command admission / queue 持有同一 Selection
          -> Runtime 校验并持久化 Selection
          -> Model Option Map 合并 reasoning + speed wire fields
          -> API-type transport 补充必要 Header
          -> Provider HTTP 请求
          -> Adapter 按物理请求观察响应实际速度（不累积正文、不另起消费链）
          -> 既有完成日志：已确认 / 服务端降档 / 未确认
```

- 用户在请求运行期间修改控件只影响下一次 Submission，不修改已经冻结的请求。
- 自定义供应商的身份、模型目录和 API Key 不拥有速度状态；其模型选择通过所选 API 类型映射。
- UI 不根据供应商名称猜测请求字段，也不直接调用平台 API。

## 验收

- 选择 `grok-4.7` 后，推理菜单显示“低 / 中 / 高 / 极高”，不再只有“关闭 / 开启”。
- 支持或允许透传快速档的 API 模型显示「标准 / 快速」，已知仅支持标准的官方模型显示「标准」。新会话空草稿和主动选模按第 3 条初始化。上一任务只提供模型身份，当前草稿保留用户改选的档位。
- 未命中精确模型规则的自定义模型显示通用推理档位；命中精确规则时按精确档位展示。
- Anthropic 选择“快速”后，请求体包含 `speed: "fast"`，请求头包含 Fast mode beta；选择“标准”后不添加 `speed`。
- OpenAI Chat Completions、OpenAI Responses、xAI、Gemini 及相同类型的自定义中转选择“快速”后，请求体包含 `service_tier: "priority"`；自定义中转选择“标准”后移除 `service_tier`，OpenAI 官方显式使用 `default`。Groq 使用 `performance` / `on_demand`。
- Composer 重渲染、草稿恢复及消息排队后，已选推理与速度均不丢失；每次排队输入使用其提交瞬间冻结的值。
- 新会话连续切换推理和速度时控件不闪退；Host 读较慢或失败时仍能看到同目标目录提供的菜单，异工作区切换不显示旧目录，校验未完成时不可提交。
- 最近提交的速度写入与读取对称；创建新会话时不复用最近的速度，已有会话未来提交缺失速度时使用模型正常默认。
- 旧字符串切换模型得到有效默认速度；新会话预热和已有会话的模型切换投影均保留已提交的速度。
- 子代理继承与动态工作流指定模型均携带完整速度选项，不能在创建模型时因缺失速度失败。
- 未来提交缺失或失效的速度在网络请求前按能力解析为正常默认，无速度能力则不传字段；最终物理请求仍严格校验，不放宽模型、思考或账号鉴权。
- 实际 SDK 流式和非流式请求均验证传输层正文与响应档位；覆盖回传快速、标准、无字段、未知字段、Responses 后续事件覆盖初始事件、Anthropic message_start、重试隔离、取消传播以及原有 raw chunk 消费者。返回标准/缺失字段时不能重试或丢失输出。
- 合成网关拒绝实际发送的快速字段后，下一次物理请求使用标准映射并纳入原准入和记账，Anthropic 同时去除 Fast mode beta。验证两种 OpenAI API 和 Anthropic 的流式及非流式路径，健康成功、其他 HTTP 400、输出已提交以及单次尝试预算不触发降档。下一次独立调用仍先尝试用户所选档位。桌面与手机宽度验证标准单档入口和多档菜单均可打开。
- 档位回退交互验证当前会话从快速更新为标准，下一次提交冻结标准；重复事实不覆盖用户重新选择的快速，其他模型、独立会话、旧轮次和后台侧路事实不应用。桌面连续投影和手机恢复快照均携带同一回退事实。
- 新建及已有会话在桌面和手机宽度验证 OAuth 兼容档位可选，初始显示「默认」，手动选「快速」后提交对应档位。默认配置和项目配置均可保存该选择。旧目录缺少速度能力时仍可打开只含「默认」的菜单，且实际提交省略速度字段。
- 目录更新通过递增 Built-in revision 发布。旧 `fast` 选择已失效时，未来提交按当前目录解析为标准档。Desktop continuous 与手机 replayable 仍由同一 Runtime 持有选择，Runner 在原物理请求生命周期内重新准入并记账。
- 宽 Composer 中，长 provider/model 名称保持单行并在可用空间内完整显示；开启系统“减少动态效果”后几何保持一致。收窄 Composer 时按 provider → model 宽度 → 图标的顺序降级，模型名不换行，发送按钮不被挤出或遮挡。

## 厂商依据（2026-10-11 核对）

- [OpenAI Fast mode](https://developers.openai.com/api/docs/guides/fast-mode)：`priority` 与 `fast` 均有效；回包可能为 `default`。
- [Anthropic Fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode)：当前支持模型、beta header 与 `usage.speed`；Opus 4.6 会静默回落标准档。
- [xAI Priority Processing](https://docs.x.ai/developers/advanced-api-usage/priority-processing)：`priority`，回包确认实际档位。
- [Gemini OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai#flex-and-priority-inference)：兼容接口接受 `service_tier: priority`。
- [Groq Service Tiers](https://console.groq.com/docs/service-tiers)、[Performance Tier](https://console.groq.com/docs/performance-tier)：快速档为 `performance`，标准档为 `on_demand`；支持模型、账号及上下文限制。

## 本次修复验证（2026-10-11）

- 已确认缺陷：通用协议映射把所有官方模型都宣告为支持快速；Groq 错用 `priority`；标准档空 Patch 未清除已存在的快速字段；请求路径缺少响应速度确认。自定义 OpenAI 中转未联机测试，不能把中转忽略参数或上游降档写成已确认原因。
- 速度相关 Adapter/模型选择/诊断测试 50/50；API Key 轮换、运行时 Header、草稿与提交回归 16/16；桌面/手机宽度速度 E2E 9/9；完整 Composer 发送 E2E 36/36。SDK 测试使用注入的虚构 HTTP/SSE 响应，不使用真实账号或产生模型费用。
- 根目录 `pnpm typecheck`、`pnpm lint` 与 CLI `pnpm --dir apps/lcode-cli typecheck`、`pnpm --dir apps/lcode-cli lint` 均曾通过；最终 Adapter 包级 typecheck 与本次文件定向 lint 通过。后续包级 lint 受到并行出现的非本次修改阻挡：`src/storage/session-store/sqlite-session-store.ts` 超过 400 行（当次报 412 行），未修改或提交该文件。架构检查：0 violations / 0 baseline / 0 new；本次 13 个可格式化文件检查通过。涉及模块为 lcode-cli 与 Web 测试夹具，Provider 规则只修改数据，不引入跨模块依赖。
- 验证环境为 Windows、Node 24.14.1、pnpm 10.34.6；Node 与 `mise.toml` 的 24.21.0 不同，CLI 工具报告 engine 警告及已有 workspace lockfile 解析警告。未验证真实供应商权益、加速幅度、macOS/Linux 或手机远控断线恢复。
- 生产诊断检索 `model.speed.observed`：`requestedSpeed` 是会话意图，`sentServiceTier` / `sentSpeed` 是实际发出的档位字段，`responseTier` 是回包档位，`speedResult=unconfirmed` 表示中转未提供可识别的确认。升级/重启加载 Built-in revision 33 后规则生效。

## 2026-12-12 推理档位、来源与拒绝归因

Provider Registry 负责推理能力。推荐解析只在同一次规则匹配中跟踪档位和映射各自的来源。个人显式配置、账号/供应商及站点、模板和精确模型、模型家族、协议、全局默认依次决定档位，同层后写优先。只设置 enabled 或速度的规则不改变推理来源。显式清空、单档、二档和自定义映射按声明校验。配置文件与历史会话保留原值。

- 对个人 API Key，只有通用规则提供开关或缺省档位，且映射能表达不同强度时才补充协议能力。Responses 使用 disabled、low、medium、high、xhigh。Chat Completions 对 GPT 5/6 系列适用，其他家族沿目录规则。Anthropic 的自适应 Claude 4.6 及后续已知型号按适用范围使用 disabled、low、medium、high，其他模型按已有目录的 effort、budget 或开关规则。未知协议保留目录默认。已声明的 minimal、max、ultra 等扩展档位严格按目录显示。
- Google 原生账号继续用账号目录的模型变体，经 Anthropic 桥生成 thinkingLevel 或 thinkingBudget。OAuth 目录与个人覆盖参与推荐预览、恢复、临时检测和正式执行。管理模型的高级设置显示当前档位来源和请求字段，个人修改即时反映，来源字段只读且不写入配置。
- 只有兼容档位明确把 enabled 和 high 映射成相同请求时，旧选择的下一次提交才转换为 high。新草稿按目录末档初始化。模型限制、历史记录和已冻结队列保持原有校验边界。
- Runner 根据实际请求体与 HTTP 400/422 的明确参数拒绝生成可选 reasoningFailure。未发送该参数、无关错误、取消和鉴权失败均不生成。Core 和 V4 对归因严格校验。错误横幅提示改选后重试，保留原始详情。拒绝终止本次调用，禁止自动降档、换 Key 或重发。

```text
Active 内置 + 账号目录 + 个人覆盖 → Provider Registry → 设置来源 / Composer 草稿
  → 提交冻结 ModelSelection → Runner 映射请求 → 拒绝事实 → Core 错误投影
  → desktop-continuous 实时帧 / web-remote-replayable 快照 → 同一错误横幅
```

验收覆盖第 52 版全局二档规则下四个 GPT 模型、精确和站点限制、固定及稀疏个人配置、历史 enabled、未知模型、各协议映射与 Gemini 预算、流式与非流式单次拒绝、两种错误投影和桌面/手机宽度的选择与设置。
