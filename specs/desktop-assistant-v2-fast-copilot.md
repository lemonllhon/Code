# LCode & LCode Dive V2 规范：极速桌面副驾与原生共享执行底座

> 状态：实施中（已批准方案 · 2026-12-31）
> 关联规范：[总体方案](lcode-dive-development-plan.md)、[P0 执行边界](desktop-assistant-p0-boundary.md)、[P1 可用小窗](desktop-assistant-p1-companion.md)、[P2 受控操作](desktop-assistant-p2-controlled-actions.md)、[P3 跨平台交付](desktop-assistant-p3-cross-platform-delivery.md)、[Computer Use 开放替代](computer-use-open-replacement.md)

## 1. 目标与边界原则

在完整保留 LCode 既有**唯一配置源（模型/账号/语音/快捷键/权限）、高危动作硬拦截与远程隔离**的前提下，把桌面副驾与 Computer Use 升级为真正顺手、极速、可视化且不抢鼠标的原生体验，并让 **LCode 主会话** 与 **LCode Dive 灵动岛** 共享同一套能力底座：

1. **单一真相源不变**：模型、凭据、离线语音（X-ASR / FunASR / API）、会话历史、高危审批与权限结论仍唯一归属 LCode Local Host / CLI。`crates/lcode-dive` 继续保持零独立模型、零独立执行器、零网络客户端。
2. **双端共享**：视觉覆盖层、直连批执行快通道、本地快捷路由以及原生 Rust 执行底座（`crates/lcode-cua-native`）由 Broker / Host 统一驱动，LCode 主会话和灵动岛同时受益。
3. **分级安全门控（L0 / L1 / L2）**：
   - **L0（只读观察）**：指哪问哪、读窗口非敏感控件概要、屏幕画框教学——免二次确认直出，强制拒绝密码框/受保护字段。
   - **L1（低危可逆操作）**：打开/切换应用、滚动、点击普通控件、填写草稿——在开启「顺滑模式（默认开）」时免前置三步确认，依赖点击前窗口/局部复核、不抢鼠标瞬借指针、人手介入自动暂停与随时秒停兜底。
   - **L2（高危不可逆操作）**：发送/删除/付款/密码凭据/权限审批——始终走 LCode 原审批链，并支持在灵动岛原地以紧凑确认胶囊（`[拒绝]` / `[允许一次]`，禁止在灵动岛直接授予 `allowAlways`/`fullAccess`）完成单次裁决。
4. **远端与手机隔离不变**：`web-remote-replayable`、SSH、WSL 与 Docker 远端会话严禁触达本机桌面助手、覆盖层或本机键鼠。

## 2. 状态所有者与时序

| 能力域                                                                                                | 唯一状态所有者                                                                            | 约束                                                                                                      |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 助手偏好（含 `voiceAutoSubmit` / `smoothActionMode` / `vadSilenceAutoStop` / `overlayEnabled`）       | LCode `ISettingService`                                                                   | 通过 `host.configSummary` 携带修订号投影给 `lcode-dive`                                                   |
| 语音采音、本地 VAD 端点检测与三态灵动岛展示                                                           | `crates/lcode-dive`                                                                       | 仅做 16 kHz PCM 采集、能量/语音端点检测、草稿与可视化；不直接访问网络或模型                               |
| 屏幕点击穿透视觉叠加层（虚拟光标、动作胶囊、高亮框与箭头标注）                                        | `crates/lcode-dive`（渲染）← Desktop Main / Host（事件驱动）                              | `WS_EX_TRANSPARENT \| WS_EX_LAYERED \| WS_EX_NOACTIVATE` + `WDA_EXCLUDEFROMCAPTURE`，截图隐身且绝不抢焦点 |
| 会话提交、模式路由、本地零延迟快捷路由、批动作快通道与内联审批裁决                                    | Desktop Main 桥接 → Local Host / CLI Runtime                                              | 复用单一 V4 `clientId` 与 `CommandInbox`；内联审批调用 V4 `resolveInteraction`，先到先得、晚到 noop       |
| 原生窗口感知、瞬借指针（Pointer Lease）、人手介入暂停、局部像素复核、像素沉降检测与 20 秒内存变化回溯 | `packages/lcode-cua` Broker → `crates/lcode-cua-native`（或兼容回退 `cua-helper` 1.0.10） | 由 Host 签发 capability + generation 鉴权；20 秒回溯仅驻内存绝不落盘                                      |

```mermaid
flowchart LR
    UI["LCode 主界面 / 设置"] <--> Host["Local Host & CLI Fast-Path"]
    Dive["lcode-dive\n灵动岛 + VAD + 点击穿透视觉层"] <-->|lcode-dive-bridge v1 additive| Main["Desktop Main 控制器"]
    Main <--> Host
    Host <--> Broker["CUA Capability Broker"]
    Broker <--> Native["lcode-cua-native (Rust Helper v2)\n或回退 cua-helper 1.0.10"]
```

## 3. 分阶段交付定义与接口契约

### 阶段 1：零摩擦语音直达 + 灵动岛内联确认 + 真“指哪问哪”

1. **设置扩展**（`packages/shared/src/domains/desktop-assistant/settings.ts`）：
   - `voiceAutoSubmit: boolean`（默认 `true`）：听写定稿后自动提交，关闭时仅落入草稿。
   - `smoothActionMode: boolean`（默认 `true`）：开启后 `auto` / `look` / `act` 自动解析当前前台/指针非敏感窗口，免去手动“预览→确认→发送”三连点；关闭时恢复严格两步确认。
   - `vadSilenceAutoStop: boolean`（默认 `true`）：本地 16 kHz PCM 自适应底噪端点检测，检测到人声后静默约 1.1 秒自动停录并定稿。
   - `overlayEnabled: boolean`（默认 `true`）：启用点击穿透屏幕视觉反馈（供阶段 2 使用）。
2. **默认快捷键**（`packages/shared/src/domains/ui-platform/shortcutCommands.ts`）：
   - `desktopAssistantVoiceInput` 默认支持 `["F8", "CmdOrCtrl+Alt+v"]`（保留原组合键同时新增单键 `F8` 一键唤起听写）。
3. **桥接协议向前兼容扩展**（保持 `protocolVersion: 1`，纯 additive）：
   - `DesktopAssistantMode` 扩展为 `"auto" | "ask" | "look" | "act"`；`modeCapabilities` 仍保持 `{ ask, look, act }`，`auto` 跟随可用能力自动路由。
   - `assistant.submit` 增加可选 `autoResolveTarget?: boolean`、`pointerRequested?: boolean`。
   - `host.configSummary` 增加可选 `assistantPrefs?: { voiceAutoSubmit, smoothActionMode, vadSilenceAutoStop, overlayEnabled }`。
   - `host.progress.pendingApproval` 增加可选 `allowOnceOptionId?: string`、`denyOptionId?: string`。
   - 新增高优先控制消息 `assistant.resolveApproval`（`interactionId`、`decision: "allowOnce" | "deny"`、`optionId?`），对应 `host.controlAck` 新增 `controlKind: "resolveApproval"`。
4. **本地零延迟语音口令与内联裁决**：
   - 执行中或 CUA 活跃时，口令「停 / 停止 / 别动 / 取消 / stop / cancel」立即派发停止或接管，不写入对话。
   - 等待审批时，灵动岛渲染紧凑确认胶囊（`[拒绝]` / `[允许一次]` + `详情`），同时支持口令「确认 / 允许 / 好 / yes / confirm」或「不要 / 拒绝 / 取消 / no / deny」原地裁决。
5. **真“指哪问哪”与智能模式路由**：
   - `auto` 模式下根据语句与能力自动判别：观察/指针提问优先走只读 `pointer` → `windowSummary`（严格拦截密码框）；操作指令在 `act` 可用时自动核验当前活跃非 LCode 窗口并派发；其余走会话问答。

### 阶段 2：点击穿透屏幕视觉层（Overlay）

1. **协议扩展**（additive）：
   - 新增 `host.overlayEvent`（`bindingId`、`bindingGeneration`、`seq`、`event`）：
     - `cursorMove`（`x`, `y`, `label?`, `durationMs?`）
     - `clickRipple`（`x`, `y`, `button`, `label?`）
     - `dragPath`（`fromX`, `fromY`, `toX`, `toY`, `label?`）
     - `highlightBox`（`id`, `x`, `y`, `width`, `height`, `label?`, `ttlMs?`, `style: "focus" | "teach" | "warning"`）
     - `arrowHint`（`id`, `fromX`, `fromY`, `toX`, `toY`, `label?`, `ttlMs?`）
     - `clear`（`id?`）
2. **Rust 全屏透明覆盖层**（`crates/lcode-dive/src/overlay.rs`）：
   - Windows 下采用独立无边框全屏 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOPMOST` + `WDA_EXCLUDEFROMCAPTURE`，`tiny-skia` 60fps 渲染弹簧虚拟光标、点击涟漪、高亮框、指引箭头与动作胶囊；闲置 0 帧唤醒。
3. **双端联动**：
   - LCode 主会话与灵动岛触发 CUA 动作或屏幕标注工具（`highlight_screen` / `show_guide`）时，Host 统一将坐标与标签广播至覆盖层。

### 阶段 3：极速桌面执行快通道

1. **结构化动作批处理与流式执行**：
   - 在 `packages/lcode-cua` 与 `apps/lcode-cli/plugins/lcode-cua-plugin` 中提供 `execute_action_batch` 流水线执行器：单次提交可包含有序多步动作，步间支持 `verify_before_click`（前台窗口与局部特征核验）与 `wait_settled`（像素/控件沉降条件），遇异常或用户纠偏立即中止剩余步骤并返回精确已完成步数。
2. **确定性本地零延迟快捷路由（Local Reflex）**：
   - 在桌面助手提交流中对明确无副作用的短指令（停止、接管、滚动、切回上一窗口、打开计算器/记事本/设置等受控白名单）支持低延迟直通，同时保留完整可审计进度回执。
3. **运行中动态纠偏**：
   - 任务运行中提交新指令支持 `steer` 语义（作废队列中尚未执行的批动作并向当前轮次注入纠偏）。
4. **窄目标局部高分裁切放大**：
   - 提供 `crop_region` 工具辅助小目标与自绘界面精准定位。

### 阶段 4：原生 Rust 执行底座 `crates/lcode-cua-native`（Helper v2）

1. **独立受控进程边界**：
   - `crates/lcode-cua-native` 独立于 `crates/lcode-dive`，仅由 CUA Broker 通过 capability + generation 鉴权拉起，继续保持 `crates/lcode-dive` 的零执行器自检约束。
2. **核心原生能力**：
   - **瞬借系统指针（Pointer Lease）**：移动与点击瞬间借用系统指针并立即归位，叠加用户在瞬借期间的手动位移。
   - **人手介入自动让权（Human-Yield）**：仅在活跃 CUA 轮次内监听非注入的真实键鼠输入，检测到用户介入即上报 `paused_by_user`（停手 3 秒可恢复或一键终止）。
   - **96×54 本地像素沉降检测（CV Settle）与点击前局部像素复核**。
   - **20 秒内存环形变化回溯缓冲**：仅驻内存、零落盘、受保护/密码区域不缓存，供模型按需核对一闪而过的提示框。
3. **渐进兼容**：
   - 通过 Broker 能力协商优先启用支持的新原语，旧版 `cua-helper` 1.0.10 仍无缝降级可用。

## 4. 验收测试矩阵

- **阶段 1**：shared 协议/设置单测、Host/Main 自动路由与内联 `resolveInteraction` 单测、Rust VAD + 语音口令 + 内联审批胶囊 + 黄金样例测试、UI 设置页测试、Chromium E2E。
- **阶段 2**：`host.overlayEvent` 协议校验与过期清除单测、Rust 覆盖层布局/动画/点击穿透单测、主会话 CUA 动作驱动覆盖层集成测试。
- **阶段 3**：批执行中止与 `possibly_sent` 边界单测、本地快捷路由白名单与高危拒放单测、动态纠偏测试、局部裁切坐标映射测试。
- **阶段 4**：`crates/lcode-cua-native` 单元测试（Pointer Lease 位移补偿、96×54 Sobel/亮度变化沉降、点击前局部像素变化拒点、20 秒内存环形缓冲淘汰、Broker 兼容降级测试）。
