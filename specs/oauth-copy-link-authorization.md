# OAuth 全渠道复制授权链接与跨浏览器回调增强规范

## 1. 背景与全渠道审计结论

针对「设置 → 基础设置 → 供应商管理 → 添加供应商 → OAuth → 登录授权 → 授权方式」中全部 **29 个内置 OAuth 渠道**（及导入的本地 OAuth 插件渠道）逐一审查「复制链接到任意浏览器粘贴完成授权」的完整链路，确认存在三层缺口：

### 1.1 前端授权界面缺口（影响全部 29 个渠道）

1. **启动阶段缺少免弹窗「复制授权链接」方式**：此前点击「开始授权」会无条件调用 `platform.openExternal` 拉起系统默认浏览器。当用户希望在指纹浏览器、独立 Chrome Profile、无痕窗口或另一台设备的浏览器中登录时，系统默认浏览器仍被强制弹出（甚至可能提前消费一次性登录态或污染默认浏览器会话）。
2. **等待授权阶段缺少「复制链接」与「复制验证码」控件**：`ProviderAuthorizationForm` 在 `pending` 状态下仅渲染「打开授权页面」按钮，未提供「复制链接」按钮、可读链接展示与设备码「复制验证码」按钮（即便 `aws-quick` 的方式 `1` 名为“复制登录链接并粘贴回调地址”，界面上也没有复制链接入口，且点击开始时仍强弹系统默认浏览器）。

### 1.2 跨浏览器 / 隔离代理 / 跨机回环回调缺口（影响 10 个回环回调渠道）

按授权完成协议，全部 29 个渠道的浏览器授权方式分为三类：

1. **云端轮询 / 设备码自动完成类（16 个渠道）**：
   `bigmodel`（4 项）、`zai`（2 项）、`codex(device)`、`plugin-lemon-codex(device)`、`copilot(device)`、`cline(0)`、`cursor(0)`、`factory(0)`、`grok(0)`、`minimax-code(0)`、`minimax-code-global(0)`、`mimo-app(0)`、`qoder(0)`、`qoder-cn(0,2,3)`、`qoder-team(0)`、`workbuddy(0)`、`workbuddy-ai(0)`。
   - **特征**：授权 URL 不依赖浏览器回连本机 `127.0.0.1`/`localhost` 端口；补齐「复制授权链接」启动与等待页「复制链接 / 复制验证码」后，粘贴到任意浏览器（含隔离代理指纹浏览器或跨设备浏览器）完成登录即可自动轮询落盘。
2. **显式授权码 / Cookie / 回调粘贴类（3 个渠道，`method: "code"`）**：
   `antigravity-cli(1,2)`、`dumate(1,2)`、`aws-quick(1)`。
   - **特征**：已具备输入框与「完成授权」按钮，但缺少「复制链接」按钮；此外：
     - `aws-quick(1)`（「复制登录链接并粘贴回调地址」）启动时不应强弹系统默认浏览器，而应自动将授权链接写入剪贴板；
     - `dumate(2)`（「粘贴请求头 Cookie」）此前 `url` 为空，补齐百度智能云登录地址（不自动弹默认浏览器），方便用户在等待页随时复制链接去任意浏览器登录取 Cookie；
     - `antigravity-cli(1,2)` 进入等待态时 `instructions` 为空，补齐打开/复制链接完成 Google 登录并粘贴授权码（或完整回调地址）的双语文案。
3. **本机回环回调类（10 个渠道，`method: "auto"` + `127.0.0.1` / `localhost` 回调监听）**：
   - 原生驱动：`codex(browser)`、`plugin-lemon-codex(browser)`、`chatgpt-api(browser)`、`gemini(browser)`、`claude(browser)`；
   - Worker 驱动：`devin(0)`、`kiro(0)`、`trae-cn(0,1)`、`trae-global(0,1)`、`zed(0)`（注：`commandcode-plan(0)` 由远端网页发起表单 `POST` 到本机回环端口，同机任意非隔离浏览器复制链接粘贴均可自动完成；跨机场景使用其 API Key 方式）。
   - **特征与缺口**：同机普通浏览器粘贴链接后可自动命中本机回环端口完成授权；但在**配置了全局/隔离代理的指纹浏览器、容器、SSH 远端 Host 或另一台设备浏览器**中粘贴链接登录时，浏览器最终重定向至 `http://127.0.0.1:<port>/...` 或 `http://localhost:<port>/...` 无法直连 Host。此前 `browser.ts` 与 `claude-auth.ts` 虽包含回调校验代码，但因 `method: "auto"` 导致 UI 无输入框、且 `ProviderAccounts.completeAuthorization` 在 `attempt.completion` 已存在时静默丢弃 `code`，Worker 驱动也未开放受控回环回调注入。

### 1.3 CLI 自拉起浏览器去重

- `grok(0)` 在 Windows / macOS 上由 `grok login --device-auth` 自行打开页面（`challenge.opened === true`）；Worker 透传 `suppressAutoOpen: true` 后，前端不再重复自动调用 `openExternal`，同时保留等待页「复制链接」与「打开授权页面」按钮供用户在任意其他浏览器重新粘贴打开。

---

## 2. 状态所有者与时序设计

### 2.1 唯一状态所有者与边界

- **Host `ProviderAccounts`**：继续作为授权 `attempt`、超时/取消、`AuthGrant` 交换、加密落盘、账号代次（`generation`/CAS）与模型目录刷新的**唯一状态所有者**。不引入第二套授权会话或独立轮询状态。
- **Driver / Worker `AuthChallenge`**：
  - 新增可选只读属性 `canPasteCallback?: boolean`（标识该 `auto` 授权支持粘贴最终回环回调 URL 或 Claude `code#state`）与 `suppressAutoOpen?: boolean`（标识启动时无需前端自动调用 `openExternal`）。
  - 新增可选方法 `submitCallback?(value: string): Promise<void>`：
    - 仅验证并向**当前 attempt 自有的回环监听器 / CLI 进程**注入回调（Worker 侧严格校验 `http:` 协议、`127.0.0.1`/`localhost` 主机名，且端口必须命中当前 `challengeId` 在 `authorize()` 阶段创建的活跃回环 `http.Server` 端口集合，零 SSRF 越权面）。
    - **输入校验失败不破坏原监听**：若用户误粘无关文本、错误端口或非本轮 `state`，`submitCallback` 直接抛出校验错误，原后台 `attempt.completion` 与回环 `http.Server` 保持 `pending` 继续等待，允许用户修正后重新粘贴或仍在原浏览器完成回环。
    - **合法回调单飞落盘**：校验通过后唤醒原 challenge 的 `done` Promise，由启动时建立的唯一 `attempt.completion` 串行执行 `completeProviderAccountAuthorization`，杜绝并发双写。
- **UI（`useProviderAccounts` + `ProviderAuthorizationForm`）**：
  - 通过 `IPlatformService.writeClipboardText`（带 `navigator.clipboard` 与非安全上下文兼容降级）写入剪贴板，严格只复制已通过 `http:`/`https:` 校验的授权 URL 或已提取的设备验证码。
  - Desktop `desktop-continuous` 与手机 Web `web-remote-replayable` 共享同一套 `ProviderAuthorization` 视图投影与表单交互。

### 2.2 时序图

```mermaid
sequenceDiagram
    participant U as 用户（桌面 / 手机 Web）
    participant UI as ProviderAuthorizationForm
    participant H as Host ProviderAccounts
    participant D as AuthDriver / PluginWorker
    participant B as 任意目标浏览器（如指纹/跨机浏览器）

    U->>UI: 选择任意 OAuth 渠道授权方式，点击「复制授权链接」
    UI->>H: startAuthorization(channelId, methodId, inputs)
    H->>D: driver.authorize(...)
    D-->>H: AuthChallenge { url, method, canPasteCallback, suppressAutoOpen }
    H->>H: 记录 attempt；若 method="auto" 启动单飞 attempt.completion
    H-->>UI: ProviderAuthorization (status="pending", url, canPasteCallback)
    UI->>UI: 不弹默认浏览器，自动复制 url 至剪贴板并展示可读链接 +「复制链接」/「打开授权页面」

    U->>B: 在任意浏览器粘贴 url 并完成登录
    alt 云端轮询 / 设备码 或 同机可达回环端口
        B-->>D: 云端轮询命中 或 浏览器直连 127.0.0.1:<port>
        D-->>H: challenge.complete() 解析出 AuthGrant
        H->>H: 单飞 attempt.completion 落盘并发布新账号视图
        H-->>UI: getAuthorization -> status="completed"
    else 隔离代理 / 跨机浏览器无法直连 Host 回环端口 (canPasteCallback=true 或 method="code")
        B-->>U: 地址栏停留在 http://127.0.0.1:<port>/callback?code=...&state=...（或显示授权码）
        U->>UI: 粘贴回调地址 / 授权码，点击「完成授权」
        UI->>H: completeAuthorization(attemptId, pastedValue)
        H->>D: submitCallback(pastedValue)（或 code 模式 complete(pastedValue)）
        D->>D: 校验本轮端口/路径/state 后注入原 challenge
        D-->>H: 原 done 解析 -> 单飞 attempt.completion 落盘
        H-->>UI: 返回 status="completed"
    end
```

---

## 3. 验收场景

1. **全渠道覆盖**：全部 29 个 OAuth 渠道的所有 `kind: "browser"` 授权方式在启动前均提供「复制授权链接」（免弹系统默认浏览器并自动写入剪贴板），在 `pending` 等待态均展示可读授权链接、「复制链接」按钮与「打开授权页面」按钮；含设备码的渠道额外提供一键「复制验证码」按钮。
2. **特殊渠道增强**：
   - `aws-quick` 方式 `1`（「复制登录链接并粘贴回调地址」）点击开始时不强弹默认浏览器并自动复制链接；
   - `dumate` 方式 `2`（「粘贴请求头 Cookie」）等待态提供百度登录链接供一键复制，且不自动弹默认浏览器；
   - `antigravity-cli` 方式 `1` / `2` 等待授权码态展示明确的中英文操作指引；
   - `grok` 方式 `0` 在底层 CLI 已自行打开浏览器时不重复调用 `openExternal`。
3. **跨浏览器回环回调粘贴**：
   - 原生回环渠道（`codex`、`plugin-lemon-codex`、`chatgpt-api`、`gemini`、`claude`）与 Worker 回环渠道（`devin`、`kiro`、`trae-cn`、`trae-global`、`zed`）均返回 `canPasteCallback: true`；
   - 在未打开系统浏览器的情况下，手动提交完整回环回调 URL（兼容 `localhost` 与 `127.0.0.1`）或 Claude `code#state` 可通过单飞 `attempt.completion` 成功完成授权并持久化账号；
   - 提交非法文本、非本轮 `state` 或非当前 challenge 拥有的端口时被安全拒绝，且原 `attempt` 保持 `pending` 不中断后续正确粘贴或自动回环。
4. **响应式与国际化纪律**：中英文词典对齐，无硬编码自然语言文案；桌面（`1280px`）与窄屏手机 Web（`320px` / `390px`）无横向溢出，触控设备输入框满足 `16px` 防缩放下限，既有授权 E2E 用例零回归。
