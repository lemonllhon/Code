# LCode Dive P1 交付可用小窗、设置页与原语音/接管联调规范

落实[开发方案](lcode-dive-development-plan.md)第 6 节的 **P1 交付可用小窗**，建立在已冻结的[P0 执行边界规范](desktop-assistant-p0-boundary.md)之上。

本阶段把桌面助手从隔离协议壳推进为端到端可用的最小产品闭环：侧边栏入口、组件检查、最小「桌面助手」设置页、从 `BUADive` (`ab3cfb13`) 提取的纯 Rust 悬浮小窗与 16 kHz PCM 按需采音管线、原本地 Host 语音听写与抢麦保护、原会话纯文本问答（`ask` 模式）、进度投影、「在 LCode 中打开」以及原会话已有 Computer Use 任务的接管同步。

P1 **严格禁止**从小窗发起新的电脑动作（`modeCapabilities = { ask: true, look: false, act: false }`）；「看一看」「帮我做」与目标预览留待 P2。

## 1. 单一所有者与数据流

| 状态 / 能力                                                                                | 唯一所有者                                                                                                 | 约束与边界                                                                                                                                     |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 桌面助手偏好 (`enabled`, `showSidebarEntry`, `placement`, `alwaysOnTop`, `progressDetail`) | `ISettingService` (`AppSettings.desktopAssistant`)                                                         | 写入 `setting.json`，零第二份配置文件；隐藏侧边栏入口后仍可在「设置 → 桌面助手」重新开启                                                       |
| 语音通道、离线模型与检测结果                                                               | 所属窗口 Local Host (`IVoiceInputService`)                                                                 | 助手与主输入框共用同一服务与检测状态；断网时已通过检测的本地模型仍可直接转写；未配置时一次跳至「配置 → 语音输入」卡片                          |
| 会话命令、进度、CUA 接管合并                                                               | 所属窗口 Local Host (`ILCodeAgentService` + `cuaTakeoverCoordinator`)                                      | Main 通过 `AttachServicePort` (`scope: { kind: "local" }`, `clientMode: "desktop-continuous"`) 复用原窗口已有 Local Host，不另起 Host 或 Agent |
| 助手组件探测、单实例子进程、窗口/Host 绑定与采音租约                                       | Desktop Main (`desktopAssistantMainController` + `desktopAssistantCoordinator` + `localAudioCaptureLease`) | 仅允许本地桌面窗口；全应用至多一个助手实例；主输入框与助手共享 `localAudioCaptureLease` 抢麦互斥；退出/崩溃自动释放                            |
| 原生悬浮小窗绘制、草稿与按需采音                                                           | `crates/lcode-dive` 进程                                                                                   | 提取自 `BUADive` (`ab3cfb13`) 的 `notch` 动效/布局与 `resampler` + WASAPI 采音思路；零第二执行器依赖与命令入口；草稿与主窗口未发送草稿彻底隔离 |

```mermaid
sequenceDiagram
    participant SB as 主界面侧边栏 / 设置页 / 输入框
    participant M as Desktop Main (组件探测 / 单实例 / 采音租约)
    participant H as 所属窗口 Local Host (local desktop-continuous)
    participant R as crates/lcode-dive (Rust 悬浮小窗)

    SB->>M: openDesktopAssistant(workspace, session)
    M->>R: --self-check (离线校验 protocolVersion=1, hasExecutor=false)
    M->>H: AttachServicePort(scope=local, clientMode=desktop-continuous)
    M->>R: spawn --bridge-stdio --nonce <n> [--window]
    R->>M: assistant.hello
    M-->>R: host.helloAck + host.configSummary + host.progress
    Note over R,H: 语音听写（断网本地可用；与主输入框共用 localAudioCaptureLease）
    alt 未配置或无可用语音通道
        R->>M: assistant.navigate("settings.voice")
        M->>SB: DesktopAssistantNavigate("settings.voice") -> 直达配置页语音输入卡片
    else 有可用通道
        R->>M: assistant.dictationStart -> 申请 localAudioCaptureLease
        M->>H: IVoiceInputService.startDictation / pushAudio / finishDictation
        H-->>M: ready / interim / fallback / final -> host.dictationEvent
        M-->>R: 定稿仅回填小窗草稿（不触碰主窗口未发送草稿，不自动发送）
    end
    Note over R,H: 纯文本问答与原会话控制接管（P1 仅开放 ask + 已有 CUA 接管）
    R->>M: assistant.submit(mode="ask", text)
    M->>H: ILCodeAgentService.sendConversationCommandV4(sendText)
    R->>M: assistant.takeOverComputerUse(expectedTurnId)
    M->>H: ILCodeAgentService.sendConversationCommandV4(takeOverComputerUse)
    H-->>SB: onDynamicCuaTakeoverState (stopping -> released / unknown)
    H-->>M: 同一回执 -> host.progress + host.controlAck -> R
```

## 2. LCode UI 与平台入口边界

### 2.1 侧边栏入口（仅桌面端）

- 位置：左下角 Footer，位于账户按钮之后、远程控制按钮之前，即 **头像 / 用户名 · 桌面助手 · 远程控制 · 设置**。
- 平台门禁：复用 `hasDesktopPlatformCapability`；Web 与手机远控视图不渲染该入口。受 `AppSettings.desktopAssistant.enabled !== false && showSidebarEntry !== false` 控制。
- 交互：
  - 组件就绪且当前为本地工作区时，点击直接唤起或聚焦/重绑同一 Rust 实例（不新增 Host/Agent）。
  - 组件缺失或不兼容时，展示紧凑 Popover，说明原因并提供「重新检测」与「打开桌面助手设置」入口，不阻断原会话。
  - 当前为远端工作区（SSH / WSL / Docker）时，明确提示桌面助手仅支持本机工作区，不发起远端绑定。

### 2.2 新增「设置 → 桌面助手」（仅桌面端）

- 注册在基础设置分区中，紧靠「电脑控制」之前；Web 与手机视图不可见。
- 第一屏固定为三组设置卡片（遵守 `DESIGN.md` 的 `text-ui-*` 与语义色板）：
  1. **启用与显示**：开启桌面助手、显示侧边栏入口（关闭后可在此重新开启）、窗口位置（顶部停靠 / 底部停靠 / 自由悬浮）、窗口置顶、进度详略（紧凑 / 详细），以及当前打开/关闭操作。
  2. **已连接的能力**（只读摘要，无重复写路径）：当前会话模型（「管理」→ 模型供应商）、语音输入状态含首选与备用数（「管理」→ `navigateToVoiceInputSettings` 一次直达语音输入卡片）、电脑控制状态（「管理」→ 电脑控制）、浏览器控制（「管理」→ 浏览器）、键盘快捷键（「管理」→ 快捷键）。
  3. **组件与诊断**：实际组件版本、协议版本（`lcode-dive-bridge v1`）、所属主窗口、运行状态、麦克风采音占用状态、「重新检测」修复入口，以及只含错误分类/耗时/版本的有界诊断列表（零业务文本/转写/凭据）。

### 2.3 主输入框与助手抢麦保护

- 主输入框 `useVoiceCapture` 在开始采集麦克风前经 `IPlatformService.acquireLocalAudioCaptureLease` 向 Main 申请采音租约；若已被另一主窗口或 Rust 助手占用，返回占用提示且绝不抢停现有录音。
- 停止、取消、异常、页面切换或窗口关闭时按 `leaseId` 幂等释放；旧释放不得清除新持有者。

## 3. `crates/lcode-dive` P1 能力与 BUADive 提取边界

从只读基线 `BUADive` (`ab3cfb13`, The Unlicense) 提取并重构两类纯展示/采音能力到 `crates/lcode-dive`：

1. **16 kHz PCM 重采样与分帧采音（`src/audio.rs`）**：
   - 提取 `BUADive/crates/buadive-voice/src/resampler.rs` 的 17-tap Hann 窗 sinc 重采样器与 80 Hz DC 阻断高通滤波器（零外部依赖），配合 `Pcm16kPacketizer` 输出严格符合桥接契约的 `1..=3,200` 字节偶对齐 s16le 帧（100 ms/帧，最多 1,200 帧）与实时音量波形电平。
   - Windows 下复用 `BUADive/crates/buadive-voice/src/raw_mic.rs` 的原生 WASAPI 采集思路（直接通过 `windows` 音频 COM 接口，不引入 `cpal`）；无设备/非 Windows 环境提供受控降级与合成测试源。
2. **原生悬浮小窗与动效（`src/notch_ui.rs`、`src/window.rs`）**：
   - 提取 `BUADive/crates/buadive-app/src/notch.rs` 的临界阻尼弹簧 (`Spring`)、紧凑/展开几何布局、音量波形条与命中测试逻辑；以 `tiny-skia` 软件渲染深浅主题界面（支持收起态、输入框草稿、听写预览与波形、任务进度、停止、CUA 接管、打开 LCode 与跳转语音设置）。
   - Windows 下通过 Win32 分层置顶窗口 (`WS_EX_LAYERED | WS_EX_TOOLWINDOW`，按配置开关 `WS_EX_TOPMOST`，`WDA_EXCLUDEFROMCAPTURE` 避开截图自捕获) 承载真实窗口，由 `--bridge-stdio --nonce <n> --window` 启用；默认 `--bridge-stdio --nonce <n>` 继续保留无头桥接模式以供自动化联调测试。
3. **继续严守 P0 零第二执行器红线**：
   - `Cargo.toml` / `Cargo.lock` 禁止引入 `buadive-*`、`reqwest`、`ureq`、`arboard`、`cpal`、`ort`、`rune-kit` 以及任何 UIA/键盘鼠标模拟 (`SendInput`) 特性。
   - `--self-check` 离线执行，报告 `hasExecutor: false, hasProviders: false, hasNativeInput: false, hasUpdater: false, offlineReady: true`，并继续拒绝 `run` / `mcp` / `connect` / `providers` / `uia-dump` / `gui` / `arena` 等上游执行参数。

## 4. P1 验收标准

1. **已配好的 LCode 可直接听写、编辑和发送**：通过真实本地 Host 桥接完成 `dictationStart → dictationAudio → dictationFinish → final` 仅回填小窗草稿（主窗口草稿不变），随后以 `mode: "ask"` 提交到绑定会话。
2. **断网时本地转写仍可用**：在离线 / 无外部网络请求条件下，`--self-check` 与本地语音通道听写全链路通过；失败且未授权远程备用时不外发音频。
3. **未配置语音时一次跳至正确卡片**：触发语音且无可用通道时，导航到 `settings.voice` → 主窗口直接打开设置页并聚焦 `configuration` 分区的 `voiceInput` 卡片。
4. **多入口抢麦互斥与 CUA 接管挂接**：主窗口与助手共享 `localAudioCaptureLease` 互不抢停；助手可显示活动 CUA 状态并发起接管，且与主会话共享同一回执；P1 下 `look`/`act` 提交一律被拒绝。
5. **Web / 手机隔离与门禁通过**：Web/手机隐藏侧边栏入口与「桌面助手」设置页；`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm verify:gates`、`node scripts/licenses.mjs check`、`cargo clippy --offline`、`cargo test --offline` 及新增单测/集成/Chromium 回归全部通过。
