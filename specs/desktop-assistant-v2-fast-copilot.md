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
   - `vadSilenceAutoStop: boolean`（默认 `true`）：本地 16 kHz PCM 自适应底噪端点检测，检测到人声后静默约 700 毫秒自动断句，开启自动提交时保持连续收音。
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
   - 等待审批时，灵动岛渲染紧凑确认胶囊（`[拒绝]` / `[允许一次]` + `详情`），同时支持口令「确认 / 允许一次 / confirm / allow once」或「不要 / 拒绝 / 取消 / no / deny」原地裁决。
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
   - **瞬借系统指针（Pointer Lease）**：移动与点击瞬间借用系统指针，成功且无人介入时立即归位。用户介入时保留人工位置。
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

## 5. 实机运行时接线与升级优先级契约

1. **随包组件优先于旧受管缓存（防重装后仍跑旧版 `lcode-dive`）**：
   - `lcode-dive` V2 升级至 `0.2.0`。
   - `desktopAssistantComponentProbe.ts` 在同时检测到 `resources/tools/lcode-dive`（随包 bundled）与 `%APPDATA%/components/lcode-dive/active`（受管缓存 managed）时并行执行 `--self-check`：
     - 两者自检均通过时，只在 `managed` 语义版本严格高于 `bundled` 时优先运行它。同版优先随包文件，缓存修改时间不参与裁决。面板展示探测选中的真实版本与来源，受管安装记录独立保存。
     - 选中随包组件时，若已存在较旧或同版不同内容的受管副本，复用组件管理器的校验、暂存和回滚流程替换磁盘缓存。忙碌时延后，不覆盖待安装的热更新或更高版本。首次安装不生成重复副本，缓存修复失败仍可从安装目录启动。
     - 当随包版本大于等于受管版本时始终优先运行随包新版本；任一候选损坏或自检失败自动降级检验另一候选。
   - 未持久化草稿 `draft-local-session` 不调用 `subscribeConversationV4`，待真实会话创建后由 `openForWindow` 重绑订阅，避免启动期产生无意义订阅报错日志。
2. **主进程令牌鉴权本地覆盖层管道（阶段 2 实机生效）**：
   - Desktop Main（`desktopAssistantOverlayBridge.ts`）监听本地命名管道 / POSIX UDS，仅接受携带 256-bit `LCODE_CUA_OVERLAY_TOKEN` 且符合 `desktopAssistantOverlayEventPayloadSchema` 的 NDJSON 帧，并转发给 `controller.emitOverlayEvent`。
   - `LCODE_CUA_OVERLAY_SOCKET` 与 `LCODE_CUA_OVERLAY_TOKEN` 在 CLI 全局 env 清洗时剔除并进入私有捕获快照（绝不泄漏给 Bash、第三方 MCP 或 `node_repl` Worker 用户代码），仅定向注入受信任官方 `node_repl` 宿主内的 `packages/lcode-cua/src/broker/runtime.js`。
   - `packages/lcode-cua/src/broker/overlay-emitter.js` 在 `get_app_state` 观察响应中缓存非敏感窗口与控件屏幕边界（不落盘、不用于权限判断），将主会话与灵动岛触发的 `left_click` / `left_click_drag` / `scroll` 与纯视觉工具 `highlight_screen` / `show_guide` / `clear_overlay` 实时非阻塞广播至点击穿透覆盖层。
3. **原生 Rust 底座 `lcode-cua-native` 打包分发与 Windows 瞬借指针接入（阶段 4 实机生效）**：
   - `scripts/build-lcode-cua-native.mjs` 与 `prepare:cua-native` / `electron-builder.config.js` 将离线校验通过的 `lcode-cua-native` 随包打入 `resources/tools/lcode-cua-native/`，并通过 `LCODE_CUA_NATIVE_BINARY_PATH` 传入受信任 `node_repl` 宿主。
   - Windows 上执行 `left_click` / `left_click_drag` / `scroll`（非纯 `a11y` 策略）时，先经 `lcode-cua-native --broker-stdio` 调用 `begin_pointer_lease`（检测人手是否正在快速移动鼠标；若 `yieldedToHuman: true` 则派发前直接返回 `controller_busy` / `not_sent` 让权），随后由 `cua-helper` 1.0.10 执行完整权限裁决与动作派发，并在返回后立即调用 `end_pointer_lease` 在动作成功、无人介入且指针仍归本次动作控制时归位。旧安装缺失组件时兼容既有路径。已配置组件握手失败或租约冲突时停止派发。

### 5.1 运行时验收

```text
本地原会话或灵动岛 → 受信任 node_repl → CUA Broker 验证来源、目标与当前轮次
  → Windows 原生组件检查人手介入 → 允许派发 → 原 Helper 执行与清理
  → 已派发的动作 → Main 验证覆盖层消息 → Rust 透传点击的窗口展示动作
人手介入或会话停止 → 取消等待中的派发或中断在途动作 → 保留派发事实并结束租约
```

- 正式 Windows 桌面包必须包含与目标架构匹配的 `lcode-cua-native`。验证实际打包目录中的组件身份及能力。旧安装及受限平台保留兼容路径。
- 本地主会话可独立显示视觉反馈。覆盖层关闭时遵守设置，弹层不激活窗口，退出和切换会话后清理。仅使用对应会话、窗口和截图帧的可靠位置，按图像与窗口尺寸换算坐标。受保护控件、丢失目标及被阻止的动作不得显示伪造点击。覆盖层异常不得改变原动作回执。
- 用户实际介入时立即让权。派发前的中止返回 `not_sent`，派发后结果未知返回 `possibly_sent` 并禁止自动重试。人工移动优先，清理不得把用户的指针拉回原位置。停止、关会话和销毁覆盖原生组件初始化期间的在途操作。
- 验收覆盖新旧组件、空白草稿切换、延迟升级、隔离管道收发、点击和拖动与滚动反馈、用户介入及原生组件自检。原生键鼠与跨屏真机验证单独记录。

## 6. 连续语音与灵动岛（组件 0.3.0）

本节更新 P2 一次性听写与停录规则。用户明确开启后才聆听。默认开启自动提交与静音断句时，点悬停时的“说话”、麦克风或使用语音快捷键进入连续对话。关闭自动提交时保留单次草稿，关闭静音断句时手动结束本句。严格模式下的观察或操作需确认目标后手动发送。配置撤销时立即结束连续录音。空闲时说“停止”退出聆听，工作时说“停止”仅停止当前操作，任何时候说“结束对话”均关闭麦克风。收起保留明显的录音状态，退出、切换绑定、出错、主动关闭和取消时停止麦克风，禁止自动重新开启。只有提交的内容进入绑定会话，不保存原始音频。

```text
手动唤起 → Rust 小球展开为胶囊 → 本地音量与语音端点 → 分句
  → Main 串行建立 attempt → Local Host 现有语音通道 → 临时字幕 → 唯一定稿
  → 当前指令单独提交 → 绑定会话按原有权限执行 → V4 计划、工具、回复摘要
  ↘ 停止或接管 → 直接通知当前绑定的原执行者 → 等待释放回执
  ↘ 继续聆听下一句，插话交给同一会话，禁止重复提交和无界堆积
```

- Rust 以本次绑定、录音代次和事件序号识别有效定稿。语音自动提交不读取旧编辑框，不发送或清除手写草稿。空白、取消、重复和旧会话的结果不发送。中间文字仅预览，明确的停止口令优先，不用片段或过期的确认批准任何操作。审批只接受同一交互明确提供允许一次和拒绝选项的请求，关闭自动发送时口述确认只写草稿。需要输入、已撤销、缺失选项或敏感的请求回主窗口处理。工作区切换到远端或其他会话立即失效旧绑定，首次草稿转正保持本次绑定。
- Main 负责音频租约与请求生命周期。连续模式先由 Main 返回本地租约就绪，Rust 检测到人声后再送首帧。Host 通道就绪后才顺序写入音频，完成前排空音频。每句定稿后换用新的 attempt，保留麦克风租约，结束对话才释放。Host 仅在正常结束且无人声或转写为空时标记 noSpeech，连续模式忽略空句继续听。撤权、主动中止与识别故障仍结束聆听。取消在初始化、推送和定稿期间均有效。冷启动快捷键等当前窗口握手后投递一次。离线与自建通道复用实际流式识别，整段识别通道只显示音量、转写状态与真实结果。
- 窗口默认呈待机小球，语音时显示波形、状态、实时字幕与结束入口。运行中可以插话、停止或接管。展开可见计划、工具和回复，保留编辑、模式切换及必要确认。只在明确编辑时激活编辑框。进度取自已有本地会话订阅，限定当前工作区、会话和轮次，不展示工具原始参数、内部推理或敏感数据。
- 验收覆盖首次快捷键、音频排序、连续两句、静默等待、插话喊停、审批、取消后的迟到回包、手写草稿保护与三态缩放。模拟音频与真实用户麦克风验收分别记录。

### 本轮本地参考记录

| 参考检出          | 核对内容                       | 采用方式与边界                                              |
| ----------------- | ------------------------------ | ----------------------------------------------------------- |
| BUADive `ab3cfb1` | 语音端点、聆听与展开的信息层次 | 适配现有 Rust 采集与会话投影。保留 LCode 的模型与权限所有者 |
| SayHand `37a5186` | 小球、状态胶囊、停止与确认     | 使用本项目的绘制器和命令通道，按绑定与录音来源隔离结果      |

本轮按本地源码和用户提供的界面评估，无上游依赖升级、账号迁移或额外模型安装。

## 7. 语音键鼠控制、可见反馈与中止

用户说“点这里”“点击搜索框，输入明天的天气”时，智能模式优先使用当前已授权的 Computer Use。对目标明确的短指令减少无关查询，能在同一次工具调用完成的观察和操作不拆成多轮。保留原始输入文字和空格。只说输入不附带回车、发送或保存。问答、观察和否定句不能提升为控制请求。区分指针位置与当前焦点，无法确认目标时要求重新定位。保留权限审批、密码框保护、前台复验和人工接管。

```text
当前语音定稿 → Main 识别意图与约束目标 → 原有会话和工具准入 → 受管键鼠动作
  → Broker 校验当前轮次与目标 → Helper 派发并清理自有按键 → 返回可核实的结果
  → 可靠的动作坐标与回执 → Main 转发 → Rust 叠层展示虚拟指针和反馈
用户喊停 / 接管 / 任务中止 → 停止新派发 → 中断等待 → 逆序松开已按下的键和鼠标 → 释放租约
```

- 允许模拟键鼠。输入生命周期由实际派发者负责，登记必须覆盖系统已按下但调用报错的情况。正常完成、异常和取消都要清理，不能把用户自己的按键一并抬起，也不能靠结束时向全桌面广播松键补救。外部脚本一旦被强制终止就无法保证其 finally 运行，实际控制需优先走受管链路。避免模型因错误的调用方式转向无人管理的裸按键序列，明确返回可操作的修正信息。下发结果不确定的操作不得自动重试。
- 用真实操作目标绘制虚拟光标。普通结束让已执行动作保留可辨认的反馈，接管、关闭、切换和失效时及时清理。禁止伪造动作、泄露输入内容或让指示层获取焦点。无需让系统指针停留在操作点。
- 验收覆盖中文短命令、点击后输入、权限与目标失败、错误调用修正、停止时释放、真实回执的坐标映射、普通结束与中止的差异。隔离夹具与真实设备分开记录。桌面继续使用现有会话和实时事件，不新增移动端重放或网络入口。
- Windows 灵动岛的麦克风、确认、拖动和停止操作应保持原应用前台，用户主动打开文字编辑时才申请输入焦点。编辑控件失焦清除本地 Shift 与输入法组合状态。
- 本地桌面同一工作区、会话与轮次用过 Computer Use 后，Bash 对可识别的 PowerShell 原生按键或鼠标按下调用给出受管替代方法，覆盖直接命令和明确执行的小型本机脚本。不干预普通脚本、纯松开动作、独立开发任务和远端执行。仅作为误用提示与拦截，不把脚本匹配当作完整的输入监控。

### 7.1 实现边界与验收

- 智能模式和自动定位的执行模式把清晰的键鼠指令提交给当前会话。沿用模型决策与审批，缩短定位和调用步骤，无固定毫秒延迟承诺。明确启动或定位指定应用的意图可以不附原前台窗口。
- `app.getState()` 提供当前窗口的结构化控件。`app.clickAndType(index, text)` 在同一写入锁和同一取消信号内派发一次点击，核实回执与唯一可编辑焦点后再派发文字。`app.typeAtFocus(text)` 只向已聚焦的字段输入。两者经私有桥启用 `requireForeground`，不能借此更换工作区或扩大权限。不要把输入内容写入动作标签。
- “点这里”由受保护的只读指针查询定位公开控件。输入框不在该接口的公开范围，“在这里输入”会提示改说“点搜索框，输入你好”，或者先聚焦再说“输入你好”。对话中的“对”“怎么点击”不能代替执行或确认。
- Windows 支持独立小窗和无小窗时的被动叠层，须启用桌面助手和操作反馈。仅显示有可信坐标与派发证据的反馈。macOS、Linux 本轮复用受管输入和停止逻辑，不新增平台画布。
- 停止先作废待处理的语音提交，在目标查询、握手或创建会话之后复验代次。CLI 按工作区、会话和轮次撤销在途调用，由同代 Helper 确认释放。外部程序自行注入的按键及未返回的原生调用无法保证立即恢复。

```text
停止 / 接管 → HostBridge 作废旧提交 → CLI 封闭当前轮次并请求 Helper 清理
取消完成 / 失败 / 接管 → Host 运行状态投影 → Main 核对窗口、工作区、会话和轮次
  → 丢弃等待绘制的事件 → 撤销当前叠层
普通完成 → 已确认动作自然淡出
```

详见[本轮对照与验证记录](./upstream-absorption-2026-12-31-voice-input-control.md)。

## 8. 独立助手真正停止任务与浏览器标签操作

### 停止与会话归属

停止按钮、停止语音命令均取消当前助手任务，不能仅接管电脑、停止听写或关闭 UI。主动“接管”保留原语义。停止时清除未派发语音，已有执行按当前绑定的 foregroundExecutionId 精确停止，正在操作电脑时还要按当前 turnId 请求接管并释放。停止优先于普通提交，重复操作幂等。提交在途时可撤销未发出提交，已下发但 ID 尚未返回的等待本次提交对应的运行投影后停止，不能误停下一轮或其他会话。小窗应显示正在停止、拒绝或未确认，不能把仅接收命令显示为已终止。切换会话或重建小窗不得遗留旧执行在同一桌面上继续操作，也不得将旧 ID 或审批投影给新草稿。

```text
小窗停止 → 结束语音待发 → 按绑定及请求标识撤销提交
  → 当前 turn 的接管与当前 execution 的 stop 独立发送 → Host/CLI 确认 → 进度终态
解绑 / 新建 → 核对旧会话活动归属 → 先处理旧任务或明确阻止切换 → 清空旧投影
```

### 关闭其他标签页

明确区分浏览器窗口、当前标签、其他标签。语音定稿时仅锁定已验证的本机浏览器窗口。当前前台不是浏览器时不能附带错误窗口，目标不唯一或保留页不明确时需提示用户聚焦目标浏览器。外部浏览器使用受管的原生标签栏动作；不把内置浏览器当作用户当前外部浏览器，不按 Ctrl+W 试错，不以网页按钮、屏幕坐标、其他窗口或脚本替代。保留原选中页，不自行关闭固定标签、跨窗操作、处理保存提示或跳过必要审批。

```text
明确关闭其他标签 → 绑定 pid 和 window_id → 复核前台及原生标签栏
  → 确认保留页和待关闭标签归属 → 每一步核对当前状态与权限 → 受管动作 → 复查结果
  → 停止、选中页变化、弹窗、歧义或不确定回执时立即中断，不重放
```

验收包括独立会话停止、仅接管、语音待发与任务竞态、旧会话隔离、同名关闭按钮与重复的标签 ID、外部浏览器和非浏览器前台、无选中项、标签变化、误命中页面元素及终态验证。使用隔离夹具，不关闭用户的实际标签。

## 折叠小窗鼠标交互

Windows 原生小窗在待机球、悬停展开的球体、紧凑胶囊主体和展开后的标题栏支持按住拖动。球体或胶囊主体单击展开，拖动只移动窗口，不录音、不展开。悬停“说话”、麦克风、停止、接管、审批和其他独立按钮保留原操作。仅明确点击录音入口或使用快捷键才启动录音。

```text
Rust 命中主体 → 记录指针屏幕坐标和窗口原点并捕获鼠标
  → 未越过 DPI 适配的移动阈值即松开 → 原主体点击，标题栏无动作
  → 越过阈值 → 保持按下位置与窗口相对关系 → 跟手移动、按工作区钳位
    → 松开 → 释放捕获 → 一次 boundsCommitted → Main 按绑定和显示器校验并保存
  → 丢失捕获 / 取消 / 窗口销毁 → 清除手势，不误触、不提交
```

验收覆盖按住移出原窗口后松开、微小抖动、拖出再返回、悬停切换和重复拖动。操作中不应抢焦点，负坐标与缩放沿用多屏定位规则。无新增存储或跨端协议，非 Windows 继续使用现有平台能力。

## 桌面助手的前台窗口与点名应用（2026-12-31）

用户编辑助手草稿不应丢失原来的操作目标。小窗只管理自己的输入焦点，Local Host 持有当前窗口的只读事实，Main 区分点名应用与依赖现场的指令，真正的操作仍由受管 Computer Use 核验、审批和执行。

```text
外部窗口 → Windows 编辑层激活，短暂记录原窗口标识
         → 有效提交或切换到语音 → 仍由编辑层占焦且原窗口有效时归还一次
         → 用户已切走或窗口失效 → 丢弃记录，不夺回
Main 准入 → Local Host 读取活动应用和聚焦窗口
          → 活动应用明确但窗口暂未聚焦 → 同一轮对原应用再读一次
          → 点名启动或切换应用 → 仅定位指定应用，操作前核实实际目标
          → 原地操作 → 仅绑定唯一有效前台窗口 → Helper 执行前复查
```

- Windows 编辑焦点只在当前窗口本地短暂保存，至少复核 HWND、PID、可见和非最小化状态。小球、拖拽、麦克风和停止不主动抢焦点。不得用模拟按键、全局钩子或延时强夺焦点。macOS、Linux 复用 Host / Main 规则，现有独立 Rust 图形小窗只在 Windows 启用。
- 仅首次读取已确定唯一外部活动应用且缺少聚焦窗口时允许一次只读复核，应用改变或多焦点时拒绝绑定。不得重复点击、输入或提交。无目标返回空列表，多应用同时活动或多窗口聚焦返回 `ambiguous_target_window`，复核后窗口或应用身份变化返回 `window_changed`，工具调用失败保留 `window-list-failed`，权限不足独立提示。
- 自动定位时明确的“打开微信给…发消息”“切到微信”“在记事本里输入…”等可在窗口查询成功且无歧义时交给受管工具。不得附带原有无关前台的窗口标识。只定位或切换时不能擅自启动，多个匹配需澄清，写入前始终确认目标和焦点。菜单、文件、指针指代、原地输入、关闭其他标签、指定目标确认和只读观察继续走已有严格路径。
- 验收覆盖直接点编辑框、回车和发送、用户切走、原窗口关闭、短暂失焦恢复、歧义及读取失败、口语点名、正文含命令、手动确认、权限、受保护控件、取消和浏览器保留页。沿用工作区和会话代次，手机回放链路无改动。
