# LCode Dive P0 执行边界、桥接协议与多入口接管规范

落实[开发方案](lcode-dive-development-plan.md)第 6 节的 **P0 先守住执行边界**，并冻结第 3.2、4、5.1 节在 P1 接入 UI 前必须确立的协议、生命周期、绑定、采音互斥、多入口接管合并与回执同步、助手自点防护和 Rust 最小启动链边界。

本阶段不开放侧边栏入口、设置页或组件下载器，不在产品路径中保留第二套模型/Agent/原生输入执行器。

## 1. 状态所有者与执行边界

| 状态                                 | 唯一所有者                                     | 边界与不变式                                                                                                                        |
| ------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 原生键鼠、目标复核、跨 Helper 设备锁 | `cua-helper` (1.0.10)                          | 唯一原生输入执行方；不接受旧版降级或第二套输入驱动                                                                                  |
| 本轮 CUA 准入、cell 取消与释放裁决   | CLI (`cuaTurnGate` + `takeOverComputerUse`)    | 按 `(workspaceKey, sessionId, turnId)` 封闭单轮；旧轮迟到结果不得影响新轮                                                           |
| 多入口接管合并与回执广播             | 所属窗口 Local Host (`cuaTakeoverCoordinator`) | 合并主会话与助手并发接管为单次 CLI 调用；同步 `stopping`/`released`/`unknown`；未确认时不再转交或重派                               |
| 桌面助手单例、窗口/Host 绑定与子进程 | Desktop Main (`desktopAssistantCoordinator`)   | 全应用至多一个助手实例；仅绑定本地 `desktop-continuous` 窗口与 Host；主窗口最小化保活，关闭/Host 退出立即失效，绝不静默转交其他窗口 |
| 本机麦克风采音资格                   | Desktop Main (`localAudioCaptureLease`)        | 覆盖多主窗口与 Rust 助手；只记占用者与代次，不存音频/会话态；不可抢停，退出即释放，旧释放不得清掉新占用                             |
| Rust 最小壳层呈现与本地草稿          | `crates/lcode-dive` 进程                       | 仅承载协议收发、有界缓冲、草稿/进度投影与优先控制；零 LLM/Agent/UIA/键鼠/更新器依赖                                                 |

```mermaid
sequenceDiagram
    participant UI as 主会话 Renderer
    participant R as Rust 助手最小壳层
    participant M as Desktop Main (绑定/采音协调)
    participant H as 原窗口 Local Host (接管合并)
    participant C as CLI (cuaTurnGate)
    participant F as 已认证 Helper 1.0.10

    R->>M: assistant.hello (protocolVersion, capabilities, pid, nonce)
    M-->>R: host.helloAck (accepted, bindingId, bindingGeneration, modeCapabilities)
    par 主会话与助手同时接管同一活动轮
        UI->>H: takeOverComputerUse(expectedTurnId)
        R->>M: assistant.takeOverComputerUse (优先于音频帧)
        M->>H: 校验 bindingId/bindingGeneration 后转发 takeOverComputerUse
    end
    H->>H: 按 (workspaceKey, sessionId, turnId) 单飞合并，广播 stopping
    H->>C: 仅派发一次 takeOverComputerUse
    C->>F: stop_computer_control(takeover=true)
    F-->>C: { stopped, released, turn_id }
    C-->>H: accepted 或 cuaReleaseUnconfirmed
    H-->>UI: 广播同一回执 (released / unknown)
    H-->>M: 同步回执 -> host.progress + host.controlAck -> R
```

## 2. 冻结的父子进程桥接协议 v1 (`lcode-dive-bridge`)

- 传输：Main 启动受控子进程（私有 stdio NDJSON 通道），逻辑上隔离控制通道与音频通道；控制消息（`assistant.stop`、`assistant.takeOverComputerUse`、`assistant.dictationCancel`）优先于音频帧与进度投影调度。
- 载荷限额：
  - 控制帧单行 UTF-8 字节上限 **64 KiB**（`65,536` 字节）。
  - 音频帧（`assistant.dictationAudio`）承载 16 kHz 单声道 16 位有符号小端 PCM：解码字节 **1..=3,200 字节**且为偶数（2 字节采样对齐），单次听写最多 **1,200 帧**（120 秒），单行上限 **8 KiB**，序号 `seq` 从 0 连续递增。
- 严格校验：所有消息对象关闭未知字段（TS `.strict()` / Rust `deny_unknown_fields`）；握手成功前拒绝一切业务消息；未知协议名、非 v1 版本、缺字段、越界载荷、禁用能力（如 `agentLoop`、`nativeInput`、`providerAuth`）、未入白名单的导航目标一律 fail-closed 并返回结构化错误码。
- 五类受限消息面（禁止暴露通用 RPC、Shell、文件系统、原始设置、凭据或 Helper 凭据）：
  1. **握手与绑定**：`assistant.hello` ↔ `host.helloAck`、`host.bindingUpdated`。
  2. **配置与进度投影**：`host.configSummary`、`host.progress`（携带单调 `progressSeq`、`cuaTurn` 与同步 `takeoverState`）、`assistant.resyncRequest`（出现 `progressSeq` 缺口时请求重同步；忽略旧 `bindingGeneration` 和重复/乱序序号）。
  3. **提交与导航**：`assistant.submit`（`requestId`、`bindingId`、`bindingGeneration`、`draftVersion`、`text`、`mode: "ask" | "look" | "act"`、`targetRef?`）↔ `host.submitAck`；`assistant.navigate`（仅白名单枚举：`session`、`approval`、`settings.assistant`、`settings.voice`、`settings.computerUse`、`settings.providers`、`settings.shortcuts`）↔ `host.navigateAck`。
  4. **听写（语音）**：`assistant.dictationStart`、`assistant.dictationAudio`、`assistant.dictationFinish`、`assistant.dictationCancel` ↔ `host.dictationEvent`（`channelGeneration`、`eventSeq`、`kind: ready|interim|fallback|final|error|busy`）。
  5. **停止与接管**：`assistant.stop`（必带非空 `expectedForegroundExecutionId`）、`assistant.takeOverComputerUse`（必带非空 `expectedTurnId`）↔ `host.controlAck`；`host.shutdown` / `host.error` / `assistant.error`。
- 模式运行时限制：`ask` 禁止工具/屏幕/剪贴板；`look` 仅允许确认范围内的只读观察；`act` 受当前绑定的 `modeCapabilities.act` 与原审批链约束。切换模式仅作用于下一次明确提交，不得扩大进行中任务的权限。
- 断连与幂等：同绑定代次内按 `requestId` 去重；发送后断连结果记为 `unknown`，重连只重建视图，绝不重放音频、提交、审批或原生操作。

## 3. 绑定失效、异常退出与双交付隔离

- **本地边界**：仅接受本地 `desktop-continuous` 窗口与工作区绑定；`remoteSessionId`、`isRemoteWorkspaceIdentity(...)` 及 `web-remote-replayable` 一律拒绝。手机恢复链不接收、不重放本机助手控制与接管事件。
- **窗口与 Host 生命周期**：原主窗口最小化不使绑定失效；原主窗口关闭、Host 退出或所有权变更时立即递增 `bindingGeneration` 使旧绑定失效，通知助手并拒绝一切旧代次消息，绝不将绑定或任务静默迁移到另一个窗口。
- **助手异常退出清理**：助手崩溃或意外断开时：
  1. 立即取消该绑定在途听写并释放其持有的 `localAudioCaptureLease`；
  2. 若该绑定发起或跟踪的活动 CUA 轮次仍在执行，原 Host 按原 `(workspaceKey, sessionId, expectedTurnId)` 发起 `takeOverComputerUse`（来源 `assistant-disconnect`），将 `released` 或 `unknown` 回执留在原主会话；
  3. 若原 Host 已退出，则标记为 `unknown`，禁止转交其他窗口或自动重试。

## 4. 共用 Computer Use 执行安全补强

- **Host 多入口接管合并**：`lcodeAgentService` 入口按 `(workspaceKey, sessionId, expectedTurnId)` 合并并发接管请求，仅向 CLI 派发一次；同时通过本地 `desktop-continuous` 专用 `onDynamicCuaTakeoverState` 广播 `stopping` → `released` / `unknown` 给主会话 UI 与助手桥。同一轮次已落入 `unknown` 时禁止重复派发。
- **CLI 释放回执竞态修正**：`sealTurn` 中止 CUA cell 后，若当前轮次在等待 Helper 释放回执期间自然结束（无新轮取代且仍为同一本地 session record），收到同代 Helper 的 `{ stopped: true, released: true, turn_id }` 时应确认已释放；若已有新轮启动或 record 失效，则拒绝且不影响新轮。
- **助手自点双层防护**：除 Helper 1.0.10 自身拦截 `dev.lcode.dive` 与助手进程名外，`packages/lcode-cua/src/broker/runtime.js` 在派发前同步拦截匹配 `assistantPid`（`LCODE_DIVE_ASSISTANT_PID` / `options.assistantPid`）、`bundle_id: "dev.lcode.dive"` 或助手进程名的 `app_ref`，返回 `permission_denied`（`possiblySent: false, retryable: false`），同时保留 `LCODE_CUA_LAUNCHER_PID` 供桌面诊断自检窗使用。

## 5. BUADive 上游最小启动链拆解基线 (`ab3cfb13`)

上游 `BUADive`（`ab3cfb13`）的 `crates/buadive-app/src/main.rs` (`run_gui`) 与 `companion.rs` (`AppDeps`) 在启动时直接构造 `ProviderEngine`、`UiaEngine`、`CursorAnimator`、`ToolExecutor`、`VoiceEngine`、`AgentHarness`、`updates` 与 `buadive_cursor::emergency_release_all_inputs`。为保证 P0 交付条件「不存在第二个执行器」，本阶段在 `crates/lcode-dive` 构建独立的最小 Rust 壳层与桥接实现（不修改上游 `BUADive/main`），并固定以下基线拆解红线：

- 依赖树禁止引入 `buadive-agent`、`buadive-providers`、`buadive-uia`、`buadive-cursor`、`buadive-voice`、`reqwest`、`ort`、`arboard`。
- 二进制仅支持 `--bridge-stdio` 与 `--self-check`，拒绝任何上游执行子命令或参数（`run`、`mcp`、`connect`、`providers`、`uia-dump` 等）。
- P1 提取原生悬浮绘制与音频采集模块时，仅允许将纯绘制/采集代码接入本壳层，不得重新接回上述执行链依赖。

## 6. P0 验收清单

1. **双端协议样例**：TS（`packages/shared`）与 Rust（`crates/lcode-dive`）对同一份黄金样例 JSON 通过一致校验，覆盖未知版本、缺字段、错误类型、未知字段、禁用能力、非法导航、超长控制/音频帧、奇数 PCM 字节、重复请求、旧代次、乱序/缺口重同步与断连不重放。
2. **零第二执行器与最小启动链**：`crates/lcode-dive` 离线通过 `--self-check`、真实子进程 `--bridge-stdio` 握手与断连测试、拒绝上游执行参数、且 Cargo 依赖树审计零禁用依赖。
3. **生命周期、绑定与采音互斥**：双主窗口 + 助手竞争麦克风不抢停、退出释放、旧释放不误清；主窗口最小化保活、关闭/Host 退出立即失效不转交；助手崩溃自动取消录音并按原身份接管活动 CUA 轮。
4. **共用 Computer Use 边界**：覆盖双主窗口并发（Helper 1.0.10 跨进程 `deviceLease` + Main 剪贴板租约 + Windows 指示条）、焦点漂移、助手自点（Broker + Helper 双层拦截，且不阻断诊断自检窗）、突发弹窗、长按与拖动中多入口并发接管（仅派发一次、释放一次、未确认不重派、旧轮不影响新轮）以及主界面 Chromium 外部接管回执同步。
