# LCode 桌面助手 P3 规范：跨平台交付、组件安装/修复/回退、多屏恢复、本地诊断与共用 CUA 兼容性

> 所属方案：[LCode 桌面助手与 Computer Use 开发方案](lcode-dive-development-plan.md) §5.3、§6 P3 阶段、§6.2、§7 A11
> 前置基线：[P0 执行边界规范](desktop-assistant-p0-boundary.md)、[P1 可用小窗规范](desktop-assistant-p1-companion.md)、[P2 受控操作规范](desktop-assistant-p2-controlled-actions.md)

## 1. 目标与唯一所有者边界

P3 在 P0 安全边界、P1 悬浮小窗与 P2 受控操作基础上，完成跨平台能力矩阵、受校验组件安装/修复/忙碌延迟替换与失败自动回退、多屏与显示器拔出位置恢复、脱敏本地诊断与性能基线，以及共用 Computer Use 的视觉稳定性门禁与旧版 Helper 能力降级验证。

| 能力 / 状态                         | 唯一所有者                                                                                                                            | 职责与不变式                                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 组件版本清单与安装/修复/回退        | Desktop Main `desktopAssistantComponentManager.ts` + [lcode-dive-release.json](../packages/desktop/resources/lcode-dive-release.json) | 校验平台架构、SHA-256 摘要、离线 `--self-check`（协议版本与零执行器边界）；录音或 CUA 活动期间延迟替换（`deferred_busy`）；升级后握手失败自动回退上一个可信兼容版本；任何失败均不影响原会话与已下载语音模型                                                     |
| 禁用与卸载收口                      | Desktop Main `desktopAssistantMainController.ts` + `desktopAssistantShortcuts.ts`                                                     | 关闭/禁用助手前取消活跃录音、若存在活跃 CUA 轮次按原身份请求接管、注销助手系统全局快捷键并失效旧绑定，保留原会话、模型与语音资产                                                                                                                                |
| 多屏与显示器拔出位置恢复            | Desktop Main `desktopAssistantDisplayBounds.ts` + Rust `crates/lcode-dive/src/window.rs`                                              | 仅在拖动结束经 `assistant.boundsCommitted` 提交经校验位置并写入 `ISettingService`；显示器移除、DPI/分辨率变化或坐标越界时自动钳位回可见主工作区，并通过 `host.boundsUpdated` 同步回悬浮小窗                                                                     |
| 跨平台能力矩阵与显式降级            | Desktop Main `desktopAssistantPlatformCapabilities.ts`                                                                                | 按 Windows / macOS / Linux（X11 vs Wayland）实测特征生成能力与降级原因码；缺失能力禁用对应入口并清晰说明原因，绝不静默伪造支持或回退整屏截图                                                                                                                    |
| 脱敏本地诊断与性能基线              | Desktop Main `desktopAssistantMainController.ts` + `desktop-assistant-p3-benchmark.mjs`                                               | 仅记录分类、版本、耗时、RSS/体积及 `unknown`/`timeout` 计数；严禁写入对话正文、转写文本、窗口内容或凭据；超时与未知结果单独统计，绝不计入成功                                                                                                                   |
| 共用 CUA 视觉门禁与旧版 Helper 兼容 | `packages/lcode-cua/src/broker/runtime.js` + `apps/lcode-cli/plugins/lcode-cua-plugin/scripts/context-guard.mjs`                      | 自动视觉等待与未验证实验默认保持关闭；视觉摘要对比仅在显式 `compareWithPrevious: true` 时比较两次已授权同窗同尺寸截图且零额外截图、不改变派发条件；旧版 Helper 缺失 `pointerContext`/`safeInput`/`interrupt`/`pasteTarget`/`richPaste` 时按能力精确 fail-closed |

## 2. 组件安装、忙碌延迟替换与失败自动回退

```mermaid
sequenceDiagram
    participant U as 设置页 / 主进程
    participant M as ComponentManager (Desktop Main)
    participant S as staging/active/previous 目录
    participant R as lcode-dive 二进制
    U->>M: install / repair(packagePath, expectedSha256?)
    M->>M: 校验平台架构、文件存在与 SHA-256 摘要
    M->>S: 复制到 staging 并执行 --self-check（协议 v1 + 零执行器）
    alt 摘要不匹配 / 自检失败 / 安装中断
        M->>S: 清理 staging，保持原 active 版本不变
        M-->>U: failed(sha256_mismatch | self_check_failed | interrupted)
    else 校验通过且助手正在录音或 CUA 执行中
        M->>S: 保留已校验 staging 包，标记 pendingUpgradeVersion
        M-->>U: deferred_busy（待空闲自动切换）
    else 校验通过且助手空闲
        M->>S: active -> previous，staging -> active（原子切换）
        M->>R: 启动并执行真实 stdio 握手校验
        alt 升级后握手失败
            M->>S: 自动恢复 previous -> active
            M-->>U: rolled_back(handshake_failed_rolled_back)
        else 握手通过
            M-->>U: applied
        end
    end
```

- **离线包与零语音模型捆绑**：组件安装/修复支持离线本地包校验，且不附带或自动下载任何语音识别模型；桌面打包管线通过 `scripts/build-lcode-dive.mjs`（`prepare:dive`）按目标平台编译并通过 `--self-check` 后落入 `packages/desktop/bundled-tools/<platformKey>/lcode-dive/`，由 `electron-builder` 打入 `<resources>/tools/lcode-dive/`。
- **手动回退**：存在已验证的 `previous` 版本时，用户可在「设置 → 桌面助手 → 组件与诊断」手动回退（同样遵守忙碌延迟规则）。
- **无兼容组件**：找不到或校验失败时仅禁用助手并保留修复入口，不影响 LCode 原会话、语音输入与远程控制。

## 3. 多屏、DPI 与显示器拔出恢复

- `AppSettings.desktopAssistant.bounds` 仅保存经过校验的 `{ x, y, width, height, displayId? }`。
- 每次启动小窗前，Main 通过 `clampAssistantBoundsToDisplays(savedBounds, displays, placement, detail)` 校验可见交集：
  - 若目标显示器仍存在且窗口可见区域充足，沿用钳位后的工作区坐标；
  - 若显示器已拔出或坐标完全落在可见工作区外，自动回退到主显示器可见工作区并置 `boundsRecovered = true`；
  - 运行期间监听 Electron `screen.on("display-removed")` / `screen.on("display-metrics-changed")`，一旦越界立即重算坐标并发送 `host.boundsUpdated`，Rust 端即时将窗口移回可见区；
  - Rust Win32 端使用 `MonitorFromPoint` + `GetMonitorInfoW` 在多屏各自工作区内拖动与钳位（兼容不同 DPI 缩放的副屏与负坐标显示器），并在 `WM_LBUTTONUP` 拖动结束时上报一次 `assistant.boundsCommitted`。

## 4. 跨平台能力矩阵与降级规则

| 平台与会话环境                            | 原生悬浮窗                                                 | 置顶与多屏定位             | 指针只读（`pointerReadOnly`）           | 语音触发模式                      | 典型降级原因码                                                                                |
| ----------------------------------------- | ---------------------------------------------------------- | -------------------------- | --------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------- |
| Windows（x64 / arm64）                    | 支持（Win32 分层窗口）                                     | 支持（按显示器工作区钳位） | Helper 1.0.10 就绪时支持                | 点击/全局键切换（无全局钩子松键） | `helper_legacy_incompatible` / `shortcut_conflict`                                            |
| macOS（arm64 / x64）                      | P3 仅 `--bridge-stdio`（原生 AppKit 浮窗未打包前显式标注） | 按平台受限                 | 须辅助功能 + 录屏双授权 + Helper 1.0.10 | 点击/全局键切换                   | `native_window_unavailable` / `screen_recording_denied` / `accessibility_denied`              |
| Linux · X11                               | P3 仅 `--bridge-stdio`                                     | X11 可用                   | Helper 1.0.10 就绪时支持                | 点击/全局键切换                   | `native_window_unavailable` / `helper_legacy_incompatible`                                    |
| Linux · Wayland                           | P3 仅 `--bridge-stdio`                                     | 窗口绝对定位与置顶受限     | 受限禁用（零整屏回退）                  | 点击/全局键切换                   | `wayland_pointer_restricted` / `wayland_positioning_restricted` / `native_window_unavailable` |
| Web / 手机远控（`web-remote-replayable`） | 不显示本机入口                                             | 不适用                     | 禁止通过小窗或远控触发本机键鼠/麦       | 沿用现有 Web 语音规则             | `local_only`                                                                                  |

## 5. `lcode-dive-bridge` v1 P3 增量消息

保持 `protocol: "lcode-dive-bridge"`、`protocolVersion: 1` 及全部 P0/P1/P2 黄金样例 100% 兼容，新增 2 条受严格校验的消息：

1. `assistant.boundsCommitted`（Assistant → Host）：`bindingId`, `bindingGeneration`, `x`, `y`, `width`, `height`（仅拖动结束发送，Main 钳位校验后持久化）。
2. `host.boundsUpdated`（Host → Assistant）：`bindingId`, `bindingGeneration`, `x`, `y`, `reason: "display_removed" | "out_of_bounds" | "user_reset"`。

## 6. 共用 Computer Use P3 策略（视觉门禁与旧版兼容）

1. **视觉稳定性实验默认关闭**：`context-guard.mjs` 的 `compareScreenshot` 仅在调用方显式传入 `compareWithPrevious: true` 且两帧均来自已授权同窗同尺寸有效截图时发出纯提示 `{ type: "lcode_cua_visual_hint", sameBytes }`；禁止隐式自动等待循环、禁止自动补截图、禁止据此绕过前置校验或改变派发策略。
2. **旧版 Helper 能力兼容**：对缺少 `pointerContext`、`safeInput`、`interrupt`、`pasteTarget`、`richPaste` 的旧版 Helper，Broker 与 SDK 均按能力精确拒绝并返回结构化错误码，绝不降级成整树导出、无目标粘贴或不可中断长按，且普通会话纯文本对话与基础窗口读取不受影响。

## 7. P3 验收标准与性能放行

1. **A11 全场景自动化回归通过**：快捷键冲突、显示器拔出位置恢复、拒绝录屏权限降级、旧版 Helper 拒绝不安全能力、组件安装中断/SHA-256 失败/握手失败自动回退与忙碌延迟替换、禁用助手完整清理并保留原会话与语音资产。
2. **跨平台矩阵与远控回归通过**：Windows / macOS / Linux X11 / Linux Wayland 能力矩阵与降级提示一致；`desktop-continuous` 与 `web-remote-replayable` 原会话与远控隔离回归全部通过。
3. **可复现性能基线**：运行 `packages/desktop/scripts/desktop-assistant-p3-benchmark.mjs` 输出真实 `lcode-dive` 二进制体积、冷/热启动握手 P50/P95、常驻 RSS、听写停录到定稿 P50/P95、接管到释放回执 P50/P95，以及与原会话同条件的截图字节数和模型请求数对比；误点、重复写入、接管后新增输入、未授权外发均为 0，超时与 `unknown` 单独统计。

## 8. 实测性能基线与平台验证范围

在 Windows x64 宿主机上对离线编译的 `crates/lcode-dive/target/release/lcode-dive.exe` 运行 `pnpm exec tsx packages/desktop/scripts/desktop-assistant-p3-benchmark.mjs` 的实测结果如下：

| 指标                         | 实测结果（Windows x64 · `--release`）                                                | 说明                                               |
| ---------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| 组件体积（`lcode-dive.exe`） | `1,056,256 B`（约 `1.01 MB`）                                                        | 离线独立构建，零语音模型、零第二执行器依赖         |
| 空闲常驻内存（WorkingSet64） | `6,385,664 B`（约 `6.09 MB`）                                                        | 真实运行态子进程采样                               |
| 空闲累计 CPU 时间            | `15.62 ms`                                                                           | 冷启动握手并待机采样                               |
| 冷启动 + stdio 握手（8 次）  | P50 `16.78 ms` / P95 `27.76 ms`                                                      | 含子进程拉起与 `assistant.hello` / `host.helloAck` |
| 热唤起 / 单实例重绑（20 次） | P50 `0.00 ms` / P95 `0.02 ms`                                                        | 复用既有子进程仅下发 `host.bindingUpdated`         |
| 听写桥接分发（20 次）        | P50 `0.00 ms` / P95 `0.01 ms`                                                        | 桥接层分发耗时（不含外部/离线 ASR 推理耗时）       |
| 接管回执投影（20 次）        | P50 `0.01 ms` / P95 `0.02 ms`                                                        | Host 释放回执投影至小窗耗时                        |
| 截图字节与模型请求数对比     | `ask`: `0 B` / `1` 次；`look`（指针只读）: `0 B` / `1` 次                            | 与原会话同条件持平，零整屏截图外发                 |
| 安全与异常计数               | 误点 `0`、重复写入 `0`、接管后输入 `0`、未授权外发 `0`、`unknown` `0`、`timeout` `0` | 超时与未知结果单独计数                             |

> [!NOTE]
> **跨平台真机验证范围说明**：本轮在 Windows x64 宿主机完成了真实 Rust release/debug 二进制、Win32 多屏工作区钳位与真实 Chromium 设置页 E2E 验证；macOS（arm64/x64）与 Linux（X11/Wayland）的能力矩阵、权限拒绝对照、显示后端降级原因码与旧版 Helper 能力拒收已由自动化回归测试覆盖，真机原生窗口与平台权限弹窗仍须在对应 macOS/Linux 真机环境中按 §4 矩阵逐项验收。

## 9. 实机联调闭环与灵动岛交互升级

针对实机打包后发现的链路断链与浮窗体验差距，明确以下不变式并纳入回归验证：

1. **Local Host V4 握手与统一 `clientId`**：`desktopAssistantHostBridge` 连接本地窗口 Local Host attachment 后，必须先执行一次幂等 V4 握手（`helloConversationV4` → `initializeConversationV4({ clientId: assistantClientId })`），且所有 `sendText` / `createSession` / `stop` / `takeOverComputerUse` 命令统一携带同一 `assistantClientId`，避免触发 `fault.connection.handshakeRequired` 或 `fault.command.clientMismatch`。
2. **空白草稿自动创建真实会话与活跃 `sessionId` 实时同步**：
   - Renderer `useDesktopAssistantRootBridge` 实时同步当前本地工作区的活跃 `activeTaskId`（`sessionId`）到 Main，并在已绑定状态下自动重绑并切换会话进度投影；
   - 若用户尚未创建会话（`sessionId` 为空或草稿占位），提交文本前先发 V4 `createSession({ workspaceId })` 取得真实 `sessionId`，再发送 `sendText` 并将新会话 ID 同步回小窗与主窗口。
3. **Host `cua-permission` 本地白名单完整性**：`cuaDiagnosticsAttachment.ts` 仅对本地 `desktop-continuous` attachment 透传 `probeAssistantCapabilities`、`listTargetWindows`、`readConfirmedTargetScope`；手机与远端连接仍返回空对象隔离。
4. **三态弹性灵动岛与原生中文 IME 输入（`crates/lcode-dive`）**：
   - **静息态（Idle 极简岛）**：默认启动为顶部居中极简胶囊（约 `88×30` 逻辑像素，带柔和投影、状态光点与悬停微弹反馈），不遮挡桌面工作区；点击或快捷键丝滑展开。
   - **紧凑态（Compact 胶囊，约 `336×44`）**：听写时展示动态声纹与实时转写字幕 + 圆形停录键；AI 执行或电脑控制进行中自动收拢为紧凑胶囊，实时滚动当前步骤并保留醒目「停止 / 接管」圆钮，避免遮挡目标操作窗口。
   - **展开输入态（Expanded 弹性卡片）**：60fps 临界阻尼弹簧平滑变形 + DPI 感知物理像素缩放 + 多层柔光阴影；在 Windows 下通过独立无边框拥有子窗托管原生 Win32 多行 `EDIT` 控件，原生支持全部中文输入法（IME）、光标选区与粘贴，并随行数自动伸缩；发送仅在收到 `SubmitAck::Accepted` 后清空草稿，拒绝/失败时保留草稿并在岛内明示原因；点击不可用的「看一看 / 帮我做」提示具体原因并支持一键前往 Computer Use 设置。
   - **安全红线不变**：保持零 `Win32_UI_Input_KeyboardAndMouse`、零 `Win32_UI_Accessibility`、零第二执行器与 100% 离线构建。

## 桌面包组件版本校验

Rust 组件通过 Cargo 的 package.version 报告实际版本。桌面端在 packages/desktop/resources/lcode-dive-release.json 声明随包目标版本，构建、落盘元数据、打包后校验和组件升级测试共用该声明。版本变更时测试直接比对 Cargo 包与发行清单，不能依靠同步修改测试常量让错误版本通过。

```text
Cargo.toml → Rust --self-check 实际版本 ─┐
桌面组件发行清单 → 随包目标版本 ──────────┴→ 核对产品、版本、协议及受限能力 → 暂存与写入元数据 → 成品复查
```

版本错配明确报告期望值与实际值。旧组件、协议错误、包含执行器或原生输入等受限能力仍被拒绝，不能通过 optional 模式跳过失败的本机自检。验收覆盖当前 Windows 目标实际构建、暂存、隔离成品目录复查和过期版本拒绝。
