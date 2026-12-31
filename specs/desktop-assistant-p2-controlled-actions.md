# LCode 桌面助手 P2 规范：开放受控操作（「看一看」「帮我做」、目标预览、原审批跳转、全局唤起与共用防误操作）

> 所属方案：[LCode 桌面助手与 Computer Use 开发方案](lcode-dive-development-plan.md) §6 P2 阶段
> 前置基线：[P0 执行边界规范](desktop-assistant-p0-boundary.md)、[P1 可用小窗规范](desktop-assistant-p1-companion.md)

## 1. 目标与唯一所有者边界

P2 在守住 P0 执行安全边界与 P1 本地悬浮小窗隔离的前提下，开放受控的「看一看」（`look`）与「帮我做」（`act`）模式、目标预览确认、原审批界面跳转、系统全局快捷键与按平台降级的语音触发，并将共用 Computer Use 防误操作回归覆盖到普通会话与桌面助手两条入口。

| 状态 / 能力                                    | 唯一所有者                                                                                                                                             | 职责与边界                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 三模式运行时工具隔离（`ask` / `look` / `act`） | `apps/lcode-cli/packages/core`（`turn-capability-exposure.ts`、`subagent.ts`、`turn-guide-drain.ts`）+ `desktopAssistantHostBridge.ts`                 | `ask` 与 `look` 强制 `toolDisallowlist: ["*"]` 零写/零副作用/零子代理；`act` 继承原会话审批策略且永不提权运行中轮次                               |
| 只读目标预览与指针观察                         | Local Host `ICuaPermissionService`（`cuaTargetPreview.ts`、`cuaWindowDiagnostics.ts`）+ Helper 1.0.10                                                  | `crates/lcode-dive` 零 UIA、零截屏、零键鼠注入；仅由已认证 Helper 枚举候选本机窗口并在用户确认后只读目标控件，拒绝密码框且零整屏回退              |
| 不透明 `targetRef` 签发与过期校验              | Desktop Main `desktopAssistantTargetPreviewStore.ts`                                                                                                   | 绑定 `(bindingId, bindingGeneration, pid, windowId, scope)`、60 秒 TTL；切窗、失活、过期或目标变更立即失效并要求重选                              |
| 原会话实时进度与等待审批投影                   | `desktopAssistantHostBridge.ts`（订阅 `ILCodeAgentService` V4 `desktop-continuous` 流）                                                                | 投影 `phase`、`activeForegroundExecutionId`、`pendingApproval` 到 `host.progress`；小窗严禁任何本地“同意/跳过审批”按钮，仅提供「前往 LCode 审批」 |
| 系统全局快捷键与按平台可用的按住说话           | `SHORTCUT_COMMANDS` + Desktop Main `desktopAssistantShortcuts.ts`                                                                                      | 保留快捷对话默认 `CmdOrCtrl+Alt+p`；录制态暂停全局注册；跨平台无可靠松键事件时退回点击/再次按键切换录音，停录/松键仅定稿入草稿、绝不自动发送      |
| 共用 Computer Use 防误操作                     | `apps/lcode-cli/plugins/lcode-cua-plugin/scripts/{context-guard,action-verification,scroll-evidence}.mjs` + `packages/lcode-cua/src/broker/runtime.js` | 普通会话与桌面助手共享同一条指针只读、突发弹窗拦截、`disappears`/`changed`/`scrolled` 验证与 `unknown` 零自动重试边界                             |

## 2. 三种模式与运行时工具隔离契约

### 2.1 模式能力矩阵

| 模式             | 允许前提（`modeCapabilities`）                                                                        | 运行时工具限制                                                                            | 屏幕 / 目标上下文                                                              | 审批与副作用                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `ask`（问一问）  | 本地绑定有效即允许（`true`）                                                                          | `toolDisallowlist: ["*"]`（0 内建工具、0 MCP、0 子代理、0 写工具）                        | 不附屏幕、不附选区、不附剪贴板                                                 | 纯问答，零写入                                                          |
| `look`（看一看） | 本地绑定有效且 Helper 1.0.10 只读目标能力就绪（`cuaEnabled && helperCompatible && permissionsReady`） | Host 在用户确认后执行单次只读目标读取，随后提交 `sendText` 携带 `toolDisallowlist: ["*"]` | 仅包含用户确认窗口的指针控件只读信息或脱敏窗口概要（不含密码框、不含整屏截图） | 禁止点击、输入、粘贴、提交及任何写工具与子代理调用                      |
| `act`（帮我做）  | 本地绑定有效且 `cuaEnabled && helperCompatible && permissionsReady`                                   | 继承原会话工具与审批策略，不绕过原审批、不强制 `yolo`                                     | 须携带经活体复核的确认 `targetRef`（窗口关闭或变更则派发前拦截）               | 经原审批链、SDK 目标锁定/弹窗拦截/回查与 Helper 1.0.10 执行；随时可接管 |

### 2.2 切换模式与进行中轮次隔离

```text
用户切模式（Rust 本地草稿态） ── 不修改运行中轮次权限
用户点击发送 ──► Main 校验 bindingGeneration / modeCapabilities / targetRef
             ──► Host 构造 sendText(requestedDelivery: 会话忙碌 ? "startNow" : "queue", toolDisallowlist)
                 ├─ 会话空闲：Core 立即启动新轮，按本轮 toolDisallowlist 锁定工具面
                 └─ 独立助手会话忙碌：按 V2 新指令优先规则切换到新轮，绝不扩大运行中轮次权限
```

- CLI Core 纵深加固：
  1. `projectTurnRequestTools` 在 `toolDisallowlist` 含 `"*"` 时返回空工具表并设置 `admit: () => "not_exposed"`；在 `"full"` 暴露模式下，只要存在非空 `disallowed` 集合也绑定 `capabilityRequest.admit`，阻断模型强行调用隐藏工具。
  2. `subagent.ts` 派生子代理时合并当前活跃轮次的 `toolDisallowlist`（在 `ask`/`look` 下 `Agent` 工具本身已被 `"*"` 禁止，零子代理派生）。
  3. 独立桌面助手空闲时保留 `queue` 的正常准入。忙碌时按 [V2 新指令优先规则](./desktop-assistant-v2-fast-copilot.md#新的完整指令优先) 使用 `startNow`，旧轮退出后立即开始新轮。

## 3. 目标预览、确认与只读保护流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant R as Rust 小窗
    participant M as Desktop Main (TargetPreviewStore)
    participant H as Local Host (ICuaPermissionService)
    participant F as Helper 1.0.10
    U->>R: 选择「看一看」或「帮我做」
    R->>M: assistant.targetPreviewRequest(mode, scope?, selectedWindow?)
    M->>H: listTargetWindows(workspacePath)
    H->>F: list_windows (排除 LCode 与小窗自身)
    F-->>H: 候选本机窗口列表（仅应用名/标题/pid/windowId，无控件值/无截图）
    H-->>M: candidates + pointerContextAvailable
    M-->>R: host.targetPreview(ready, candidates, selectedTarget{refId, scopeSummary, dataSentToModelSummary})
    U->>R: 核对目标窗口与模型接收范围并确认，点击发送
    R->>M: assistant.submit(mode, text, targetRef:{refId})
    M->>M: 校验 bindingGeneration、TTL、未过期、非保护字段
    alt mode == "look"
        M->>H: readConfirmedTargetScope(pid, windowId, scope)
        H->>F: pointer_only 或无截图 get_app_state
        alt 密码框/保护字段 或 窗口已变
            F-->>H: protected_field / window_changed（零内容、零整屏回退）
            H-->>M: 拒绝
            M-->>R: host.submitAck(rejected, reasonCode: protected_field | target_changed)
        else 只读成功
            H-->>M: 脱敏只读摘要
            M->>H: sendText(text + 确认范围只读摘要, toolDisallowlist:["*"], requestedDelivery:按忙闲选择)
            M-->>R: host.submitAck(accepted)
        end
    else mode == "act"
        M->>H: listTargetWindows 复核 (pid, windowId) 仍存活且未替换
        alt 窗口消失或替换
            M-->>R: host.submitAck(rejected, reasonCode: target_changed)
        else 目标一致
            M->>H: sendText(text + 目标窗口锁定提示, requestedDelivery:按忙闲选择)
            M-->>R: host.submitAck(accepted)
        end
    end
```

- **密码框 / 保护字段零外发**：角色命中 `/password|secure|protected/iu` 或 `sensitive === true` 时立即拒绝，返回 `protected_field`，不返回任何文本值，禁止降级为整屏截图。
- **窗口无法确定 / 已变更**：候选窗口为空、目标窗口关闭或标题/归属失效时返回 `window_unavailable` 或 `target_changed`，小窗要求用户重选目标，禁止猜测焦点窗口。

## 4. 原审批投影与跳转同步

```mermaid
sequenceDiagram
    participant C as CLI Runtime (原审批链)
    participant H as Local Host (ILCodeAgentService V4)
    participant M as Desktop Main (AssistantHostBridge)
    participant R as Rust 小窗
    participant L as LCode 主窗口
    C-->>H: ConversationFrame(pendingInteractions: [permission])
    H-->>M: onDynamicConversationFrame (desktop-continuous)
    M-->>R: host.progress(phase: waitingApproval, pendingApproval:{interactionId, summary, scopeDisplayName})
    U->>R: 点击「前往 LCode 审批」（无本地跳过/同意按钮）
    R->>M: assistant.navigate(destination: "approval")
    M->>L: restore/show/focus 原窗口 + 激活绑定会话 + 定位审批卡
    M-->>R: host.navigateAck(accepted: true)
    U->>L: 在原审批界面批准或拒绝
    C-->>H: ConversationFrame(pendingInteractions: [])
    H-->>M: onDynamicConversationFrame
    M-->>R: host.progress(phase: running/idle, pendingApproval: undefined)
```

- 仅允许 `desktop-continuous` 本地订阅投影审批状态；`web-remote-replayable` 手机恢复链不受干扰，也不得经小窗触发本机输入。

## 5. 系统全局快捷键与按平台降级的语音触发

在 `packages/shared/src/domains/ui-platform/shortcutCommands.ts` 新增 3 条 `channel: "system"` 命令（保留 `openQuickConversation` 默认 `CmdOrCtrl+Alt+p`）：

| 命令 ID                      | 默认键位          | 语义                                                                                                          |
| ---------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `summonDesktopAssistant`     | `CmdOrCtrl+Alt+d` | 全局唤起/展开或收起桌面助手（未运行时自动绑定最近活跃的本地桌面窗口）                                         |
| `desktopAssistantVoiceInput` | `CmdOrCtrl+Alt+v` | 全局触发助手听写；跨平台无可靠系统级松键事件时降级为点击/再次按键切换启停录音，停录仅定稿进草稿、绝不自动发送 |
| `desktopAssistantTakeOver`   | `CmdOrCtrl+Alt+x` | 全局快速接管当前活动 Computer Use 轮次，回执同步至主会话与小窗                                                |

- Desktop Main 由 `desktopAssistantShortcuts.ts` 统一注册与注销，复用与 `quickConversationShortcutOwner` 相同的冲突校验、快捷键录制态暂停（`setShortcutRecordingActive`）和异常关闭清理逻辑。
- `ShortcutSettingsSection` 自动按 `channel: "system"` 在桌面端展示并执行物理等价冲突检测与抢绑确认；Web 端不展示系统全局快捷键。

## 6. `lcode-dive-bridge` v1 P2 增量消息

保持 `protocol: "lcode-dive-bridge"`、`protocolVersion: 1` 及全部 P0/P1 黄金样例 100% 兼容，新增 3 条受严格 Schema 校验的消息：

1. `assistant.targetPreviewRequest`（Assistant → Host）：`requestId`, `bindingId`, `bindingGeneration`, `mode: "look" | "act"`, `scope?: "windowSummary" | "pointer"`, `selectedWindow?: { pid, windowId }`。
2. `host.targetPreview`（Host → Assistant）：`requestId`, `bindingId`, `bindingGeneration`, `mode`, `status`, `reasonCode?`, `candidates[]`, `selectedTarget?`。
3. `host.shortcutAction`（Host → Assistant）：`bindingId`, `bindingGeneration`, `action: "summon" | "toggleDictation" | "takeover"`, `triggerMode?: "clickToToggle" | "pushToTalk"`。

上述消息同步加入 `bridgeProtocolFixtures.json`（含合法与非法样例），由 TypeScript 与 Rust 测试双端对称校验。

## 7. P2 验收标准

1. **§1.1 完整任务端到端通过**：听写定稿仅入草稿（不触碰主窗口草稿）→ 切「看一看」预览并确认目标后只读解释 → 切「帮我做」确认目标并受原审批链约束 → 接管回执双端同步 → 「在 LCode 中打开」返回绑定会话。
2. **只读场景零写入（含 A07）**：`ask` 与 `look` 全链路 0 写/0 点击/0 输入/0 提交/0 子代理工具调用；「看一看」指向密码框返回 `protected_field` 且零值/零整屏外发；切换模式不扩大进行中轮次权限。
3. **目标变化零误点（含 A07 / A10）**：焦点漂移、目标窗口替换/关闭、突发弹窗/模态层在派发前拦截，实际写入 0 次且零自动重试。
4. **结果未知零自动重发（含 A10）**：`disappears`、`changed`、`scrolled`（≥2 稳定锚点，拒绝树截断与旁栏误动）、断连与超时均停在 `unconfirmed` / `unknown`，零自动补滚与零自动重发。
5. **全仓质量门禁通过**：`pnpm typecheck`、`pnpm lint`、`pnpm --dir packages/lcode-cua lint`、`pnpm verify:gates`、`pnpm architecture:check --changed`、`cargo clippy --offline --all-targets -- -D warnings`、`cargo test --offline`、UI / CLI / CUA / Helper 1.0.10 / Chromium E2E 与公开内容安全扫描全部通过。
