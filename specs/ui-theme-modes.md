# 全局主题与组件品控

## 产品规则

普通界面的设置、商店、引导、对话框标题，以及工具详情、附件上传进度和表格预览控件均使用 `text-ui-*`。用户修改界面字号后，这些文字随字号设置更新。欢迎语继续使用专属字号，代码、终端与 Diff 内容由各自设置控制。

参考 Trace-Browser 的七色主题和 desktop-admin-frontend-theme 品控要求，沿用 LCode 的语义 token、共享组件与 UI 字号体系。

| 持久化 id     | 中文     | 英文           | 基底    | 页面 / 文字 / 强调色        |
| ------------- | -------- | -------------- | ------- | --------------------------- |
| system        | 跟随系统 | System         | dynamic | 跟随暗夜黑 / 草木灰         |
| zai-dark      | 暗夜黑   | Night Black    | dark    | #0c0c0e / #fafafa / #8a99dd |
| zai-light     | 草木灰   | Botanical Gray | light   | #f8fafc / #1e293b / #1e293b |
| sepia-light   | 落晖黄   | Sunset Yellow  | light   | #faf7f2 / #44392c / #7a6349 |
| midnight-blue | 天空蓝   | Sky Blue       | light   | #eef7ff / #102d44 / #0c6098 |
| forest-dark   | 远山绿   | Mountain Green | light   | #f1f7ed / #1d3321 / #356e3b |
| cinnabar      | 朱砂红   | Cinnabar Red   | light   | #fff3ef / #3e1f1a / #b83a2f |
| inkpurple     | 烟墨紫   | Ink Purple     | dark    | #141019 / #f5effa / #a78bfa |

用户可见顺序同表。旧 id 保持有效；midnight-blue / forest-dark 的颜色与基底按本次产品要求升级为 Trace 风格浅色。legacy light / dark 仍归一为 zai-light / zai-dark。无效偏好回落 zai-dark，默认仍为深色。

## 唯一所有者、接口与边界

- packages/ui/src/themeConfig.ts 为纯主题注册表，拥有 id、基底、i18n key、色板、白名单和 legacy 归一；公开入口 @lcode/ui/theme-config。useTheme.ts 重导出既有接口。
- Zustand store/index.ts 的 theme / setTheme 是主窗口唯一运行时所有者，localStorage 的 lcode-theme 为持久化偏好；applyTheme 为 DOM 投影写点。设置、侧栏、引导入口均由 THEME_OPTIONS 派生，经既有 store 路径写入。
- 桌面主窗口和资源管理器、Web 首屏和 Zustand 只从 `lcode-theme` 读取主题。Zustand 只从 `lcode-locale` 恢复语言。浏览器中仅存有 ZCode 偏好时，LCode 各入口应用自己的默认值。
- Desktop / Web 入口在 React 渲染前复用 applyTheme；Web HTML 内联首屏脚本在 Vite transformIndexHtml 中由同一注册表生成，禁止另存手工白名单。CSS 加载前使用选中主题的真实色板作为背景、文字和 theme-color 种子。
- 资源管理器没有业务 store：复用 applyTheme，监听 storage；system 模式也响应 matchMedia 变化。它只读取偏好，不回写或参与业务广播。
- 主窗口广播仍由 applyingBroadcast 防回环；主题是 UI 偏好，不进入 Host/session/remote attachment 协议。
- 深基底挂 dark + 唯一 theme-id；浅基底仅挂 theme-id。dark utility 统一由根 dark 类控制，显式选择优先于 OS。局部强制浅色继续使用 theme-zai-light 完整变量块。
- 终端、代码、Mermaid、原生标题栏经 resolveTheme 折叠明暗；跟随系统、快捷键仍落 zai 对。办公室预览固定浅色的边界保持。

```mermaid
sequenceDiagram
  participant Picker as 设置/侧栏/引导
  participant Store as Zustand setTheme
  participant Storage as localStorage
  participant DOM as applyTheme
  participant Other as 其他窗口
  Picker->>Store: 合法主题偏好
  Store->>Storage: 归一后持久化
  Store->>DOM: 注册表解析基底和唯一 class
  Store->>Other: 既有广播（接收期间禁止重播）
  Other->>DOM: 同一 applyTheme
  Storage-->>Other: 资源管理器 storage 事件（只读）
  Note over DOM: HTML 首屏脚本也由注册表生成；React 接管不改变颜色
```

## 组件品控

- 主题选择器按用户反馈改为统一 Lucide 线性符号，移除三色月牙/圆点拼接。system/暗夜黑/草木灰/落晖黄/天空蓝/远山绿/朱砂红/烟墨紫分别用 Monitor/Moon/Sun/Sunset/CloudSun/Mountain/Flame/Sparkles。共享 ThemeSwatch 保持现有接口，统一 size-4、1.75 线宽与当前主题 foreground-subtle；符号只作装饰，完整主题名称和选中标记表达选择。设置页已选值、选项、侧栏和引导页共用同一组件；主题注册表、色板、状态写入与持久化不改变。
- 页面、结构区域、卡片、输入、菜单、popover、tooltip、toast、选中/悬停/错误/禁用状态均消费现有语义颜色，不复制组件规则。正文/辅助文字在常用 surface 上对比度至少 4.5:1；状态与主按钮文字也需验证。
- 不改变 Electron 透明根背景；Web 根背景、color-scheme 和 theme-color 跟随实际选中主题。
- 取消全局强制清除焦点的规则；base 提供键盘 focus-visible 兜底，组件自行使用语义 ring 或输入边框，forced-colors 使用系统 Highlight；不覆盖组件的焦点样式或浮层 shadow。
- Button/Input 使用 min-height 而非固定文字容器高度；大字号不能裁切控件文字。Textarea 复用 Input 的边框、背景、placeholder 和 focus token。
- 新会话问候与品牌图标进入普通文档流。按用户确认恢复大尺寸渐隐 Logo：复用 app-logo.svg，宽度取 60vw / 20rem / 32dvh 的最小值，保留浅色 0.24、深色 0.32 透明度与旧版向下渐隐遮罩；遮罩仅作用于图标，不能覆盖标题或 composer。欢迎标题使用限定此入口的 text-ui-greeting token，桌面 UI 字号 +16px（默认 30px），窄屏或手机触控界面 +10px（默认 24px），自然换行，不测量/缩放独立字号，不改变其它 UI 刻度。
- 320px 窄屏、短窗口和 20px UI 字号允许内部自然滚动，标题/图标不能被 composer 遮挡。中文/英文与 office/coding 的时间问候继续可用。
- 大标题保留 relaxed 行高容纳跨平台中文字体字形；≤500px 短视口收紧空态间距，保持大字和输入区域可达。
- 按用户最终确认，草稿采用两区布局：Logo 与问候在输入区上方剩余空间居中；composer（含推荐入口）贴底并保留 16px + 手机 safe-area 底部边距。取消固定 29dvh 顶部基准；两区共用当前 viewport 高度，上区高度不足时安全居中退为从顶部内部滚动，不允许输入框覆盖问候。既有 centerEmptyStateWithDock 是草稿布局入口，不新增状态或重新挂载 composer；真实会话保持既有 sticky/吸底语义。
- 大 Logo 保持原尺寸与渐隐，只用宽高比 3:2 的透明裁切框承接上部图形，收去渐隐尾部的空白占位；图标框至问候固定 8px。裁切与 mask 只作用于装饰图标，不覆盖文字，仍无测量/定位状态。
- 布局参照用户提供的 Codex 截图：上区的 Logo/提示语成组居中，与下方输入区之间保留剩余空白；不把输入框加入欢迎内容的居中组。既有 compact 参数仅收紧水平留白。

```mermaid
flowchart LR
  Viewport[窗口 / 手机视口变化] --> CSS[CSS 两行布局 / 短视口自然滚动]
  CSS --> Group[上区图标框与问候居中 / 同一 composer 贴底]
  Intent[既有 Timeline 滚动意图] --> Owner[ConversationTimeline 唯一滚动所有者]
  Owner --> Draft[草稿初次定位 scrollTop=0]
  Owner --> Session[真实会话既有吸底 / sticky / scroll memory]
```

- 保持紧凑圆角、语义状态、清晰层级、减少动态效果；尊重 prefers-reduced-motion。共享组件修复影响 Desktop 和 Web。
- 普通 Button 默认单行，长文案换行仅由局部响应式布局选择；完整表单、浮层和状态验收遵循 frontend-component-quality.md。

## 会话页面元素多色字体配色（2026-12-04）

### 问题背景与产品规则

此前会话页正文、标题、加粗、行内代码、列表序号/圆点、引用块、表头、推理思考、工具调用动作和系统时间线分隔线几乎全部落回 `foreground` / `foreground-subtle` / `foreground-subtlest` 单一灰褐/灰白阶，高密度技术回复（含大量行内代码、路径、哈希、列表与工具记录）缺少语义色彩锚点，视觉上显扁平、杂乱、难以快速扫读。

本规格为会话页所有主要展示元素建立统一的语义颜色变量族 `--color-chat-*`，并同步校准 7 套主题的 6 组用户提及节点色（`file` / `skill` / `command` / `subagent` / `session` / `plugin`）。所有 7 套主题共享同一组语义变量名，不引入单主题私有变量，也不修改 Electron 透明根背景与既有 `--color-icon-blue`、`--color-markdown-inline-code` 兼容变量。

### 会话页元素与语义 Token 映射

| 会话页面区域   | 具体元素                                                                                   | 语义 Token                                                                                        | 设计职责                                                         |
| -------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 助手正文       | 普通段落、表格正文单元格                                                                   | `--color-foreground`（既有）                                                                      | 保持冷静高对比主阅读墨色，不喧宾夺主                             |
| 助手正文       | Markdown 标题 `h1`–`h6`、KaTeX 公式、左侧轮次导航当前刻度                                  | `--color-chat-heading`                                                                            | 章节锚点，呼应主题主色调                                         |
| 助手正文       | Markdown 加粗 `strong`（升级为 `font-semibold`）、Markdown 表头 `th` 文字                  | `--color-chat-strong`                                                                             | 关键结论与列标题强调，Windows 中文字体下也有清晰区分             |
| 助手正文       | Markdown 斜体 `em`、引用块 `blockquote` 正文                                               | `--color-chat-em`                                                                                 | 文学性注释与引用语态                                             |
| 助手正文       | 引用块左侧竖线与微弱底色、水平分隔线 `hr` 混合色                                           | `--color-chat-quote-border` / `--color-chat-quote-bg`                                             | 清晰框定引用内容                                                 |
| 助手正文       | Markdown 行内代码 `` `code` `` 文字 / 胶囊底色 / 细描边                                    | `--color-chat-inline-code-fg` / `--color-chat-inline-code-bg` / `--color-chat-inline-code-border` | 将路径、版本号、命令、哈希与散文清晰分离                         |
| 助手正文       | Markdown 外链 `a` 与工作区文件引用链接                                                     | `--color-chat-link`                                                                               | 适配当前主题的可点击链接色，替代跨主题失配的硬回落蓝             |
| 助手正文       | 有序列表序号 `ol::marker` 与无序列表圆点 `ul::marker`                                      | `--color-chat-list-marker`                                                                        | 为多级列表建立清晰的左侧扫读韵律                                 |
| 助手正文       | Markdown 表头 `th` 底色（含表格放大预览弹窗吸顶表头）                                      | `--color-chat-table-head-bg`                                                                      | 不透明表头底色，确保滚动吸顶不透底                               |
| 助手正文       | 围栏代码块头部语言/文件名标识                                                              | `--color-chat-code-label`                                                                         | 技术标签色，与代码块工具按钮分离                                 |
| 用户消息       | 用户气泡正文                                                                               | `--color-chat-user-fg`                                                                            | 在 `bg-accent` 气泡上保持 ≥ 4.5:1 的清晰墨色                     |
| 用户消息       | `@file` / `$skill` / `/command` / `@subagent` / `#session` / `@plugin` 提及标签            | `--color-*-node-foreground`（既有 6 组）                                                          | 7 套主题独立校准，在页面底色与用户气泡 `accent` 底色上均 ≥ 4.5:1 |
| 推理过程       | `ReasoningTrigger` 图标与「思考」标签、展开态左侧导线                                      | `--color-chat-reasoning`                                                                          | 区分内部思考语态与外部工具动作                                   |
| 工具与工作记录 | 工具摘要图标、动作动词（读取/编辑/终端/搜索等）                                            | `--color-chat-tool-kind`                                                                          | 运行态保留呼吸动画，静息态以清晰操作色标示动作                   |
| 工具与工作记录 | 工具目标文件名芯片、工作历史头主标签、阶段折叠标题、后台结果标题                           | `--color-chat-tool-target`                                                                        | 介于正文与弱元信息之间的清晰目标层级                             |
| 时间线与元信息 | 时间线分隔线（压缩/分叉/模型切换/目标校验）图标与文案                                      | `--color-chat-marker`                                                                             | 系统里程碑与正文视觉区分                                         |
| 时间线与元信息 | 消息时间戳、删除线 `del`、工具次级路径、推理耗时与正文、待发送状态、尾注开关、子代理兜底行 | `--color-chat-meta`                                                                               | 低干扰辅助信息，同时保持页面底色上 ≥ 4.5:1 可读                  |

### 七套主题会话色板

| Token                     | 暗夜黑 (`zai-dark`)      | 草木灰 (`zai-light`)    | 落晖黄 (`sepia-light`)  | 天空蓝 (`midnight-blue`) | 远山绿 (`forest-dark`) | 朱砂红 (`cinnabar`)     | 烟墨紫 (`inkpurple`)     |
| ------------------------- | ------------------------ | ----------------------- | ----------------------- | ------------------------ | ---------------------- | ----------------------- | ------------------------ |
| `chat-heading`            | `#9db2ff`                | `#24478f`               | `#8f3b1a`               | `#0a548a`                | `#255d2e`              | `#a82d23`               | `#c4b5fd`                |
| `chat-strong`             | `#f6d08a`                | `#0f5c4e`               | `#235a54`               | `#3b3085`                | `#784316`              | `#1d466e`               | `#f7cf86`                |
| `chat-em`                 | `#d4b8f8`                | `#6b3fa0`               | `#6a4375`               | `#663d7a`                | `#623f75`              | `#753564`               | `#f0abcb`                |
| `chat-quote-border`       | `#7c8ad6`                | `#5b76a8`               | `#b36a43`               | `#2b7fb8`                | `#4d8554`              | `#c45347`               | `#9d7cf2`                |
| `chat-quote-bg`           | `rgba(138,153,221,0.08)` | `rgba(36,71,143,0.045)` | `rgba(143,59,26,0.055)` | `rgba(12,96,152,0.06)`   | `rgba(53,110,59,0.06)` | `rgba(184,58,47,0.055)` | `rgba(167,139,250,0.09)` |
| `chat-inline-code-fg`     | `#f79d7e`                | `#b83b28`               | `#9e2f3d`               | `#a83b24`                | `#a63a2b`              | `#0f6159`               | `#fba38d`                |
| `chat-inline-code-bg`     | `#261d1b`                | `#f7ece9`               | `#f4e8e1`               | `#f7ebe7`                | `#f6ece6`              | `#e7f1ee`               | `#2e2027`                |
| `chat-inline-code-border` | `#4a342e`                | `#e7cfc8`               | `#e2cbc1`               | `#e0c6be`                | `#dfcac0`              | `#c4dcd6`               | `#5a3946`                |
| `chat-link`               | `#67c3ff`                | `#0369a1`               | `#1d5d8a`               | `#005fa3`                | `#145c82`              | `#1a538a`               | `#7dd3fc`                |
| `chat-list-marker`        | `#8a99dd`                | `#2b6cb0`               | `#a65a28`               | `#1570a6`                | `#35733e`              | `#b83f33`               | `#b794f6`                |
| `chat-table-head-bg`      | `#191a23`                | `#edf2f7`               | `#efe6d8`               | `#dceefa`                | `#e2efdc`              | `#fae2db`               | `#241e32`                |
| `chat-code-label`         | `#6ee7d8`                | `#0f6e6e`               | `#2e6650`               | `#0d6b66`                | `#146666`              | `#1d567a`               | `#6ee7b7`                |
| `chat-reasoning`          | `#c4a5ff`                | `#6d44b8`               | `#6f4685`               | `#5b3fa3`                | `#5f4199`              | `#663d94`               | `#d8b4fe`                |
| `chat-tool-kind`          | `#5eead4`                | `#0f7063`               | `#356846`               | `#0d6e5f`                | `#136966`              | `#1b664b`               | `#5eead4`                |
| `chat-tool-target`        | `#d4d4dc`                | `#334155`               | `#5a4734`               | `#1d4666`                | `#2c4d35`              | `#593028`               | `#ddd2ea`                |
| `chat-marker`             | `#93c5fd`                | `#3b5998`               | `#7a5230`               | `#22608a`                | `#3a6646`              | `#8a4439`               | `#93c5fd`                |
| `chat-user-fg`            | `#f4f7ff`                | `#10243a`               | `#33271a`               | `#0b2236`                | `#122616`              | `#2e1410`               | `#fbf8ff`                |
| `chat-meta`               | `#9898a6`                | `#5c6b7f`               | `#70604d`               | `#3e637d`                | `#4a644b`              | `#754940`               | `#b0a0c4`                |

### 唯一所有者、边界与验证要求

- 状态所有者不变：主题仍由 Zustand `theme/setTheme` 唯一拥有，经 `applyTheme` 投影到根 class；会话页多色配色是纯 CSS 变量与共享展示组件语义类投影，不新增状态、持久化键、协议字段或跨窗口事件。
- 局部强制浅色（`.theme-zai-light`）包含完整 `--color-chat-*` 定义，确保文档预览等局部浅色容器不受深色根主题串色。
- 浏览器回归测试 `packages/web/test/conversation-theme-typography.test.mjs` 需在全部 7 套主题与 `system` 明暗模式下，针对桌面（1280px）和手机（390px）、14px/20px 字号、中英文，断言各会话元素（标题、加粗、斜体、引用、行内代码、链接、列表标记、表头、代码块标题、用户气泡与 6 类提及、推理、工具动作/目标、工作历史、时间线分隔线、时间戳、轮次导航）实际 `getComputedStyle` 色彩满足层级区分（不退化为与正文同色），且全部文本元素对比度 ≥ 4.5:1，无横向溢出，并产出七主题截图人工核查。

## 会话页面元素多色字体配色（2026-12-04）

### 问题背景与产品规则

此前会话页正文、标题、加粗、行内代码、列表序号/圆点、引用块、表头、推理思考、工具调用动作和系统时间线分隔线几乎全部落回 `foreground` / `foreground-subtle` / `foreground-subtlest` 单一灰褐/灰白阶，高密度技术回复（含大量行内代码、路径、哈希、列表与工具记录）缺少语义色彩锚点，视觉上显扁平、杂乱、难以快速扫读。

本规格为会话页所有主要展示元素建立统一的语义颜色变量族 `--color-chat-*`，并同步校准 7 套主题的 6 组用户提及节点色（`file` / `skill` / `command` / `subagent` / `session` / `plugin`）。所有 7 套主题共享同一组语义变量名，不引入单主题私有变量，也不修改 Electron 透明根背景与既有 `--color-icon-blue`、`--color-markdown-inline-code` 兼容变量。

### 会话页元素与语义 Token 映射

| 会话页面区域 | 具体元素 | 语义 Token | 设计职责 |
| --- | --- | --- | --- |
| 助手正文 | 普通段落、表格正文单元格 | `--color-foreground`（既有） | 保持冷静高对比主阅读墨色，不喧宾夺主 |
| 助手正文 | Markdown 标题 `h1`–`h6`、KaTeX 公式、左侧轮次导航当前刻度 | `--color-chat-heading` | 章节锚点，呼应主题主色调 |
| 助手正文 | Markdown 加粗 `strong`（升级为 `font-semibold`）、Markdown 表头 `th` 文字 | `--color-chat-strong` | 关键结论与列标题强调，Windows 中文字体下也有清晰区分 |
| 助手正文 | Markdown 斜体 `em`、引用块 `blockquote` 正文 | `--color-chat-em` | 文学性注释与引用语态 |
| 助手正文 | 引用块左侧竖线与微弱底色、水平分隔线 `hr` 混合色 | `--color-chat-quote-border` / `--color-chat-quote-bg` | 清晰框定引用内容 |
| 助手正文 | Markdown 行内代码 `` `code` `` 文字 / 胶囊底色 / 细描边 | `--color-chat-inline-code-fg` / `--color-chat-inline-code-bg` / `--color-chat-inline-code-border` | 将路径、版本号、命令、哈希与散文清晰分离 |
| 助手正文 | Markdown 外链 `a` 与工作区文件引用链接 | `--color-chat-link` | 适配当前主题的可点击链接色，替代跨主题失配的硬回落蓝 |
| 助手正文 | 有序列表序号 `ol::marker` 与无序列表圆点 `ul::marker` | `--color-chat-list-marker` | 为多级列表建立清晰的左侧扫读韵律 |
| 助手正文 | Markdown 表头 `th` 底色（含表格放大预览弹窗吸顶表头） | `--color-chat-table-head-bg` | 不透明表头底色，确保滚动吸顶不透底 |
| 助手正文 | 围栏代码块头部语言/文件名标识 | `--color-chat-code-label` | 技术标签色，与代码块工具按钮分离 |
| 用户消息 | 用户气泡正文 | `--color-chat-user-fg` | 在 `bg-accent` 气泡上保持 ≥ 4.5:1 的清晰墨色 |
| 用户消息 | `@file` / `$skill` / `/command` / `@subagent` / `#session` / `@plugin` 提及标签 | `--color-*-node-foreground`（既有 6 组） | 7 套主题独立校准，在页面底色与用户气泡 `accent` 底色上均 ≥ 4.5:1 |
| 推理过程 | `ReasoningTrigger` 图标与「思考」标签、展开态左侧导线 | `--color-chat-reasoning` | 区分内部思考语态与外部工具动作 |
| 工具与工作记录 | 工具摘要图标、动作动词（读取/编辑/终端/搜索等） | `--color-chat-tool-kind` | 运行态保留呼吸动画，静息态以清晰操作色标示动作 |
| 工具与工作记录 | 工具目标文件名芯片、工作历史头主标签、阶段折叠标题、后台结果标题 | `--color-chat-tool-target` | 介于正文与弱元信息之间的清晰目标层级 |
| 时间线与元信息 | 时间线分隔线（压缩/分叉/模型切换/目标校验）图标与文案 | `--color-chat-marker` | 系统里程碑与正文视觉区分 |
| 时间线与元信息 | 消息时间戳、删除线 `del`、工具次级路径、推理耗时与正文、待发送状态、尾注开关、子代理兜底行 | `--color-chat-meta` | 低干扰辅助信息，同时保持页面底色上 ≥ 4.5:1 可读 |

### 七套主题会话色板

| Token | 暗夜黑 (`zai-dark`) | 草木灰 (`zai-light`) | 落晖黄 (`sepia-light`) | 天空蓝 (`midnight-blue`) | 远山绿 (`forest-dark`) | 朱砂红 (`cinnabar`) | 烟墨紫 (`inkpurple`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `chat-heading` | `#9db2ff` | `#24478f` | `#8f3b1a` | `#0a548a` | `#255d2e` | `#a82d23` | `#c4b5fd` |
| `chat-strong` | `#f6d08a` | `#0f5c4e` | `#235a54` | `#3b3085` | `#784316` | `#1d466e` | `#f7cf86` |
| `chat-em` | `#d4b8f8` | `#6b3fa0` | `#6a4375` | `#663d7a` | `#623f75` | `#753564` | `#f0abcb` |
| `chat-quote-border` | `#7c8ad6` | `#5b76a8` | `#b36a43` | `#2b7fb8` | `#4d8554` | `#c45347` | `#9d7cf2` |
| `chat-quote-bg` | `rgba(138,153,221,0.08)` | `rgba(36,71,143,0.045)` | `rgba(143,59,26,0.055)` | `rgba(12,96,152,0.06)` | `rgba(53,110,59,0.06)` | `rgba(184,58,47,0.055)` | `rgba(167,139,250,0.09)` |
| `chat-inline-code-fg` | `#f79d7e` | `#b83b28` | `#9e2f3d` | `#a83b24` | `#a63a2b` | `#0f6159` | `#fba38d` |
| `chat-inline-code-bg` | `#261d1b` | `#f7ece9` | `#f4e8e1` | `#f7ebe7` | `#f6ece6` | `#e7f1ee` | `#2e2027` |
| `chat-inline-code-border` | `#4a342e` | `#e7cfc8` | `#e2cbc1` | `#e0c6be` | `#dfcac0` | `#c4dcd6` | `#5a3946` |
| `chat-link` | `#67c3ff` | `#0369a1` | `#1d5d8a` | `#005fa3` | `#145c82` | `#1a538a` | `#7dd3fc` |
| `chat-list-marker` | `#8a99dd` | `#2b6cb0` | `#a65a28` | `#1570a6` | `#35733e` | `#b83f33` | `#b794f6` |
| `chat-table-head-bg` | `#191a23` | `#edf2f7` | `#efe6d8` | `#dceefa` | `#e2efdc` | `#fae2db` | `#241e32` |
| `chat-code-label` | `#6ee7d8` | `#0f6e6e` | `#2e6650` | `#0d6b66` | `#146666` | `#1d567a` | `#6ee7b7` |
| `chat-reasoning` | `#c4a5ff` | `#6d44b8` | `#6f4685` | `#5b3fa3` | `#5f4199` | `#663d94` | `#d8b4fe` |
| `chat-tool-kind` | `#5eead4` | `#0f7063` | `#356846` | `#0d6e5f` | `#136966` | `#1b664b` | `#5eead4` |
| `chat-tool-target` | `#d4d4dc` | `#334155` | `#5a4734` | `#1d4666` | `#2c4d35` | `#593028` | `#ddd2ea` |
| `chat-marker` | `#93c5fd` | `#3b5998` | `#7a5230` | `#22608a` | `#3a6646` | `#8a4439` | `#93c5fd` |
| `chat-user-fg` | `#f4f7ff` | `#10243a` | `#33271a` | `#0b2236` | `#122616` | `#2e1410` | `#fbf8ff` |
| `chat-meta` | `#9898a6` | `#5c6b7f` | `#70604d` | `#3e637d` | `#4a644b` | `#754940` | `#b0a0c4` |

### 唯一所有者、边界与验证要求

- 状态所有者不变：主题仍由 Zustand `theme/setTheme` 唯一拥有，经 `applyTheme` 投影到根 class；会话页多色配色是纯 CSS 变量与共享展示组件语义类投影，不新增状态、持久化键、协议字段或跨窗口事件。
- 局部强制浅色（`.theme-zai-light`）包含完整 `--color-chat-*` 定义，确保文档预览等局部浅色容器不受深色根主题串色。
- 浏览器回归测试 `packages/web/test/conversation-theme-typography.test.mjs` 需在全部 7 套主题与 `system` 明暗模式下，针对桌面（1280px）和手机（390px）、14px/20px 字号、中英文，断言各会话元素（标题、加粗、斜体、引用、行内代码、链接、列表标记、表头、代码块标题、用户气泡与 6 类提及、推理、工具动作/目标、工作历史、时间线分隔线、时间戳、轮次导航）实际 `getComputedStyle` 色彩满足层级区分（不退化为与正文同色），且全部文本元素对比度 ≥ 4.5:1，无横向溢出，并产出七主题截图人工核查。

## 验收

### 选中、悬停与询问输入（2026-10-12）

每个主题按「主背景、悬停辅助、选中强调」三色搭配，复用现有 background、hover/surface-hover/menu-hover、selected/card-selected/accent：

| 主题   | 主背景    | 悬停辅助  | 选中强调  |
| ------ | --------- | --------- | --------- |
| 暗夜黑 | `#0c0c0e` | `#35343b` | `#30384f` |
| 草木灰 | `#f8fafc` | `#e6ebec` | `#d3dfe8` |
| 落晖黄 | `#faf7f2` | `#ece6d9` | `#e5d7c1` |
| 天空蓝 | `#eef7ff` | `#e1edf3` | `#b9dcec` |
| 远山绿 | `#f1f7ed` | `#e5ebdc` | `#cbdeca` |
| 朱砂红 | `#fff3ef` | `#f1e5de` | `#f1cfc7` |
| 烟墨紫 | `#141019` | `#302939` | `#443454` |

- 七种主题的 `selected`、`card-selected`、`hover`、`surface-hover` 和 `menu-hover` 只在主题变量块定义，选中与悬停必须区别于页面、窗口框架、卡片、popover 和分段容器底色；不新增主题 id、颜色变量或组件内固定色板。
- 设置侧栏使用 selected，未选文字与图标继承次级前景，已选使用主前景。插件市场、自动化任务/状态筛选、使用统计 API/OAuth、日期范围与 Token 活动页签使用同一 selected 语义；悬停不能覆盖已有选中高亮。共享 Tabs 的 line 变体保留选中下划线。
- 使用统计热力图的零用量格子使用既有 heatmap-0 的低强度中性色，与 surface 容器区分；只改变显示，不改变用量、分级、补齐日期和三种统计模式。
- 询问窗口单选、多选和自定义回答行保持各自既有状态与提交语义。未选多选框必须有可见边界，已选以 primary/primary-foreground 显示勾选；键盘焦点不能覆盖已选背景。回答 textarea 保留共享输入的背景、边框、placeholder 和 focus-visible 样式，仍按内容增高、最多五行内部滚动。权限选项与共享 Checkbox/输入控件纳入同类检查。
- Git 图的已选提交行也保留 selected，悬停和键盘焦点不改写已选填色；未选行使用 hover，焦点使用现有输入焦点色。
- 状态所有者不变：主题由既有 Zustand theme/setTheme 拥有，经 applyTheme 投影；导航、筛选、询问草稿仍由各自组件/现有 store 拥有。只改 CSS 投影与可访问标签，不新增持久化、服务、协议或跨窗口事件。

```mermaid
flowchart LR
  Theme[既有 theme/setTheme] --> Apply[applyTheme 根 class]
  Apply --> Tokens[现有主题语义变量]
  Click[点击 / 键盘 / 回答输入] --> Owner[原组件导航、筛选或询问草稿状态]
  Owner --> Attributes[aria-current / aria-pressed / aria-selected / aria-checked]
  Tokens --> View[同一组件的选中、悬停和输入样式]
  Attributes --> View
```

- 浏览器回归使用真实设置页、插件列表、自动化页、使用统计组件与 ElicitationDialog；覆盖七种主题、中文/英文、1280px 与 390/320px、14/20px 字号，验证点击/键盘切换、选中背景与容器/悬停不相同、文字可读、未选框可见、回答输入焦点可见、提交保留所选项及自定义文本、无横向溢出。跟随系统分别验证明/暗投影。
- Windows/Linux/Web 的不透明窗口框架与 macOS 的透明框架均保留原布局和背景语义；浏览器只能验证 renderer 分支，不视为 macOS/Linux 原生实机结果。

1. 设置、侧栏、引导均展示 system + 七色主题，中英文完整。连续切换不会残留 theme 类；刷新保持偏好；旧 id/无效值/legacy 值解析正确。
2. OS dark 下选浅色、OS light 下选深色，utility、原生控件、图标、代码/终端明暗与选择一致；system 随 OS 实时变化。
3. HTML 在应用 bundle 执行前获得准确背景和 class；三个入口复用共享解析，不存在主题白名单副本。
4. 资源管理器跟随 storage 与 system，主窗口双向同步无广播回环。
5. 浏览器 E2E 在 1440×900、1280×720、827×547、390×844、320×568，中英、14/20px、所有主题验证问候完整、logo 已加载且可见、无文档横向溢出。
6. 真实共享 Button/Input/Textarea、表格、菜单、弹窗、状态提示、主题选择器验证对比度、长文案、键盘焦点、disabled/selected、Escape 回焦与 reduced-motion。
7. 实际执行主题回归 E2E、pnpm typecheck、pnpm lint 和 pnpm architecture:check --changed，报告真实结果与环境限制。

## 选中态修复验证记录（2026-10-12）

- 新增 `packages/web/test/selection-theme.test.mjs`，三项场景分别已通过：设置导航；七主题的插件市场、自动化筛选、统计页签、多选和回答提交；共享控件、单选、权限反馈、Git 提交选中与 system 明暗投影。覆盖中文/英文、1280/390/320px 与 14/20px 字号，检查实际 computed style 和文字对比度，不只检查 class/aria。修复前已复现选中与底色相同、未选框边界不可见。
- 七主题截图位于 `.tmp/selection-theme/`，已逐主题检查询问卡片。主前景和次级文字在 selected、hover、popover 上均满足 4.5:1。
- `pnpm typecheck`、`pnpm lint`、本轮 16 个文件的格式检查及定向 `git diff --check` 通过；架构 baseline 0 / new 0。UI/Web 沿用现有模块，未新增业务 owner、跨包接口、广播、持久化或协议时序。11 个生产文件相对本轮开始增加 91 行、删除 81 行，净增加 10 行。
- 现有使用统计交互 6 项通过。`usage-overview.test.mjs` 两项失败：运行时 `usage-analytics-data.js` 返回 `longestSessionMs=7200000`（2 小时），而测试按同名 TypeScript 夹具的 `1200000` 期待 20 分钟；本轮未改写这两个数据文件。
- 现有全局主题套件的 6 个子场景通过；欢迎页批量导航到 `?timeline&font=20&english` 两次超时，父 suite 因此失败。相同页面在独立浏览器中加载成功，`readyState=complete`，无待加载图片、请求或页面异常；批量导航超时的原因未确认，不计为通过，也不将其归因于已确认的主题样式问题。
- 本轮在 Windows 的 Chromium 验证共享 renderer，未运行 macOS/Linux 原生实机或重新生成安装包。
