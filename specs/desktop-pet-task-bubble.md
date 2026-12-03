# 桌面宠物任务气泡

## 产品规则

- 参考用户提供的“宠物上方紧凑状态卡”布局，只增强独立透明桌宠；继续使用已下载并启用的宠物，不替换角色，不增加内置素材。快捷对话的左右走动、悬停挥手与显示位置规则不变。
- 当前会话运行或等待输入时自动展开气泡；其他状态只在鼠标悬停、键盘聚焦或拖动时展开，平时只露出宠物。气泡替代原来身体下方的单行状态文字，不恢复上方工具条。
- 气泡显示当前会话标题、配置中的提供方/模型、当前回合的可用工时、近期可见工具操作数、最多三条最近操作（工具概要或“思考”）及当前状态（准备、思考、执行工具、回复、等待输入、完成、失败、离线、待机）。不展示思考正文、回复正文、工具输出、环境变量或原始 JSON。
- 工具概要复用 shared 的 compact summary，仅保留名称、文件路径/命令等已有短摘要，限定长度、单行截断，完整短摘要可悬停阅读；一律文本渲染。操作数明确标为“近期 N 步”，只统计当前已加载回合的工具行，不冒充完整会话的全量步骤。
- 当前回合仅取同一 snapshot 中最后一轮的行；新一轮开始不得沿用上一轮的工具或回复状态。窗口只读当前 pane 的匹配 live 快照；sessionId 不匹配、草稿或失去 live 连接时清除气泡详情，离线仍可通过悬停看到基本状态，不展示旧会话信息。
- 工时复用对话的权威 activeMs / endedAt / startedAt 规则和秒级显示时钟。只有正在呈现且运行中的未结算计时需要 tick；隐藏或结束后停止，不据 UI 时钟判断任务是否在跑。
- 有当前 plan 时显示真实“计划 completed/total”和完成比例；无 plan 时不伪造百分比，运行态只展示不定进度条。减少动画时保留状态和静态进度，停止循环动画。
- 原生画布基准调整为 280×320 DIP，气泡在宠物上方、透明背景内显示，四周保留透明边缘；缩放继续由 Main 同步窗口几何与 zoom。尺寸常量由 shared 公开入口提供，原显示器约束、初始右下定位和 0.5×～2×菜单均复用该常量，不增加窗口角色或 IPC 字段。
- 气泡和身体共用原窗口拖动能力，身体继续点击唤起快捷对话和接收文件；透明留白穿透规则见[桌宠输入区域](desktop-pet-input-regions.md)。不添加发送、停止或审批捷径。右键菜单、Escape、owner/token、旧目标回收、全部模式快捷对话独占交接、远控隐藏和关闭无占位保持原合同。
- 使用现有主题和 text-ui 字号，兼容中文/英文、深浅主题、窄显示器和系统 DPI；气泡内容变化不改变窗口位置、抢焦点或重建样式节点。

## 所有者与事件顺序

Controller / Runtime 仍唯一拥有会话事实，SessionPane 的原 lease 投影是唯一读取入口。新增纯摘要函数只派生有界展示数据，QuickConversationSurface 传给原 DesktopPetSurface；只读展示不创建额外订阅、Host、队列、持久化或市场请求。

```mermaid
sequenceDiagram
  participant C as 原 Controller / Runtime
  participant P as 当前 SessionPane / 原 lease
  participant Q as 原 QuickConversationSurface
  participant V as 桌宠 portal / 气泡
  participant M as Main 原生窗口 owner
  C-->>P: 原 desktop-continuous snapshot / delta
  P->>P: sessionId + live 校验，派生状态与有界摘要
  P->>Q: 同一当前会话摘要
  Q->>V: 文本 / 最近操作 / 计划事实
  V->>V: 仅展示工时 tick，状态不由时钟决定
  V->>M: 原 move / scale / show / hide 意图
  M-->>V: 原几何和缩放投影
  Note over P,V: 换会话或断线立即丢弃旧详情；手机远控仍不呈现
```

## 验收

- 摘要单测覆盖当前回合边界、行窗口截断、工具概要限长、思考正文不泄露、流式阶段、真实计划比例、未知工时、断线和换会话拒绝旧数据。
- 几何单测覆盖新基准、0.5×/2×缩放及窄工作区边界。
- Windows 原生 E2E 覆盖运行自动展开、操作/回复实时更新、计划进度、无计划不定进度、空闲悬停查看、挥手、原地更新/样式稳定、深浅/中英文、缩放和透明边缘。已有身体拖动、点击、投递、原生快捷对话和五位置回归继续执行。
- 执行 pnpm typecheck、pnpm lint、架构与目标格式检查；未实测的平台如实记录。

## 实现与验证（2026-10-27）

- 变更位于现有 ui/shared/desktop 与 Web 测试夹具边界；会话状态仍由原 Controller / lease 唯一拥有，摘要按快照 memo 化，展示时钟不写状态。尺寸常量经 shared 既有公开入口复用。功能索引校验通过：121 个唯一节点、187 条有效边与 12 个快捷对话源码种子。
- 状态/摘要/原生几何单测 11 项通过，Windows 原生 E2E 5 项通过，Web/远程目录附件回归 15 项通过。覆盖九行动画、拖动/点击/投递、缩放、透明边缘、五种位置、快捷对话独占交接、气泡阶段/进度、空闲显隐、减少动画、中文深色和英文浅色。
- 首次并行启动原生与 Web 预览时出现首屏加载超时；独立串行重跑上述 E2E 全部通过，没有通过增加等待时长修改产品同步逻辑。
- Node 24.21.0；pnpm lint、架构检查和目标格式检查通过，架构 baseline 0、新增 0。UI 与 Desktop Main 的独立 tsc --noEmit 通过。首次全仓 typecheck 通过，最终复查被其他本地未完成测试阻塞：network-observation.test.ts 缺少网络观测导出，localTtftPreparation.test.ts 缺少命名导出，lcodeAgentPreparationTiming.test.ts 引用的实现尚不存在；这些无关文件保持不动。
- 基线检查已执行两次，均因远程 Git SSH 连接关闭而无法完成 fetch，未修改 Git 连接或宣称远端新鲜。
- 只读复制当前已下载的 v2 宠物到隔离测试库，使用示例任务数据检查真实角色组合，截图为 packages/desktop/.e2e-artifacts/pet-task-bubble-preview.png；原库未写入。深浅气泡截图也已检查。没有替换已安装客户端、部署 CF 或在 macOS/Linux 实测。
- 本次范围共 20 个文件，净增 711 行（含 spec、单测与 E2E）；无关本地改动不纳入本次范围。

## 透明桌宠运行气泡零高频 VSync 唤醒收敛（2026-12-03）

### 根因与产品规则

- 真机 20 分钟实测发现：开启独立透明置顶桌宠且后台有任务执行工具期间，即使主窗口已最小化或切到其他软件，共享的 `renderer` 与 `gpu-process` 仍累计各自消耗约 600s CPU。根因是 `PetTaskBubble` 在运行态挂着两个连续无限 CSS 动画：`LoaderCircle` 的 `motion-safe:animate-spin` 与无计划时的 `.pet-task-indeterminate`（`pet-task-progress 1.6s infinite alternate`），它们以屏幕刷新率持续触发透明分层窗口的 DWM 合成。
- 新规则（保持 `desktop-pet-bubble`、`role="progressbar"`、`aria-valuenow=null`、`.pet-task-indeterminate` 类名与既有状态文案、步骤列表和 1 秒工时时钟完全不变）：
  - **非悬停默认态零持续 CSS 动画**：`.pet-task-spinner` 与 `.pet-task-indeterminate` 默认 `animation: none` 且不预挂 `will-change`，不定进度条以静态渐变胶囊表达“进行中但无明确百分比”，避免在透明置顶窗口上后台空转 60–240Hz 合成帧。
  - **悬停按需动效**：仅当用户把指针移入 `.desktop-pet-surface:hover` 且未开启 `prefers-reduced-motion: reduce` 时，启用 GPU 合成动画（`pet-task-progress` 改用 `translate3d` 并仅在悬停态声明 `will-change: transform`）；移出或开启 `prefers-reduced-motion: reduce` 立即恢复静态。

### 验收

1. 静态性能单测断言 `PetTaskBubble.tsx` 不再直接使用常驻 `animate-spin`，且 `desktopPet.css` 中 `.pet-task-indeterminate` 与 `.pet-task-spinner` 仅在 `:hover` 触发 GPU 合成动画、非悬停默认 `animation: none`。
2. 真实 Chromium / Electron 回归验证：运行态非悬停下 `.pet-task-indeterminate` 与 `.pet-task-spinner` 的 `animationName === "none"`；悬停后激活；`prefers-reduced-motion: reduce` 下即使悬停仍保持 `animationName === "none"`。
