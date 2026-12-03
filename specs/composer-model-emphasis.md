# Composer 各思考档位 Spark 特效

## 产品规则

- 按用户 2026-10-20 的最新要求，所有模型、每个思考级别都显示 Spark，包括显式 `default` 和未指定思考档位时的默认状态；取代旧版「旗舰模型或最高思考级别」准入。聊天输入框内部显示由下沿升起、独立漂移和明暗闪烁的小火花，下沿保留主题色底光。参考 [React Bits Prompt Bar](https://reactbits.dev/micro/prompt-bar) 的 Spark 预览；正文、工具条及键盘焦点保持可读可用。
- 整体外观按同一参考统一：主会话 Composer 使用 `prompt-bar` 呈现，普通/强调态共用稳定的中性输入表面，深色外边框视觉透明，浅色使用轻薄中性边缘；聚焦不出现整圈品牌色描边或背景突变。保留真实 1px 边框维持布局、子控件键盘焦点及拖放反馈。其他行内编辑入口保持默认呈现。
- 空输入区按一行内容高度起步，12px 内边距、8px 编辑区/工具条间距、16px 外圆角；随实际文本和手机安全字号自然增高。长占位文案单行省略，完整内容保留在既有 `aria-placeholder`，不能让绝对定位占位层折行覆盖工具条。工具条统一 `text-ui-caption`、28px 控件基线与 8px 内圆角。普通模型/速度/添加入口为次要文字色，最高有效思考档显示 Sparkles 图标和主题色；权限警示颜色保留原语义。发送键可提交时用前景/输入表面反色，禁用时为低对比中性色块，不叠加整体半透明导致图标发灰两次。
- 深色保留左下角起、向上及向右消散的主题放射底光与明亮火花。浅色保持既有纸白/暖白输入底色，下沿仅使用浅薄的中性明暗层次，不将大面积品牌色铺在白底；火花从品牌色的 OKLCH 色相派生并限制色度，不强制给中性主题增加蓝紫饱和度，最高档标签对输入表面对比至少 4.5:1。浅色火花缩小光晕，键入时加深粒子以增强白底对比；深色键入继续增亮。两者均随输入加速及放大，不放大整片背景。模型/思考入口接续左侧动作排列，速度靠近发送侧。所有颜色沿用语义 token，过渡只涉及颜色/透明度及按钮按压；减少动态效果下无过渡。
- 强度只按当前模型 `optionSpecs.reasoningLevel.values` 的目录顺序判断，复用关闭档位识别；不依赖模型系列、旗舰猜测、价格或展示名称。非关闭档位（包含 `default`）从首项 0.28 递增至末项 1，中间按相对索引均匀映射；关闭、缺失、非法、无配置和单一档位均显示 0.28 的基础效果，不推断其为最高强度。删除旧旗舰系列/版本比较规则，不保留双重准入或模型名特例。
- 已选模型必须存在于当前目标目录且未禁用。读取中暂存的同目标目录沿用既有展示规则；无目录、模型被删除/禁用、切换工作区后目录未就绪时不显示旧特效。
- 所有有效模型的每个档位均有火花与底光，档位越高，速度、底光、可见粒子数量、大小及透明度越强；降低档位同步减弱。普通模型与旗舰模型遵守同一规则。`default/low/high/ultra` 四档时强度依次为 0.28/0.52/0.76/1。切档不改变输入框几何或草稿；输入不可编辑或正在提交时停用，运行中仍可编辑的下一条草稿按其自身选择展示。
- Desktop 与手机 Web 共用实现；所有主题使用现有 brand/foreground token。`prefers-reduced-motion` 停止漂移与打字反馈，隐藏粒子，仅保留静态底光；强制颜色模式隐藏全部装饰。
- CSS 负责固定数量火花的独立运动和闪烁，位置、大小、时长与相位由稳定的展示常量给出，不能在 render 随机生成或增加业务状态。粒子不越出输入壳，顶部正文区域逐步淡出，窄输入框减少可见数量。
- 打字时由原生编辑器 `beforeinput` 或 `paste` 捕获事件触发可见反馈：火花立即约 3 倍速上升、放大约 70%、增强对比和光晕，持续键入保持激发；最后一次输入后先保持 100ms，再于 650ms 内平滑回到当前档位的基础效果。不能只检查动画存在而没有可感知变化，也不放大整片背景。Lexical 会阻止 `input` 冒泡，且首字符受控插入时不会产生后续 `input`；粘贴也由 Lexical 接管，不能依赖后续浏览器 `beforeinput`。两个捕获事件收口同一瞬态激发过程，不读取正文或剪贴板内容。`ComposerModelSparks` 独占瞬态激发值、最后输入时间和唯一 RAF；新输入刷新同一激发过程，不重建或增加粒子。关闭特效、切档、减少动态效果、强制颜色及卸载时取消 RAF 并复位，旧帧不得覆盖新档位。不增加业务状态或额外提交，不使用 React 每帧更新、指针追踪、额外依赖或持久化开关。装饰不接受指针，不进入无障碍树，不新增文字或键盘焦点。

## 所有者、接口与事件顺序

- Provider Registry / 当前目标的 `ModelSelectionView` 仍拥有目录，Composer draft 仍拥有下一次提交的完整 `ModelSelection`。
- `resolveComposerModelEmphasis(selection, view)` 是纯展示投影；有效模型返回 0.28 至 1 的强度，无目录/无效模型返回 0。不读 Session、不补齐档位、不改写草稿。
- `ConversationComposer` 从现有 props 计算投影，通过 `ChatPromptEditor` 的可选 `modelEmphasis` 传给输入壳。后者默认关闭，启用时挂载 `ComposerModelSparks`；其他编辑入口保持原契约。
- `ChatPromptEditor.presentation` 仅决定外观；`ConversationComposer` 显式选择 `prompt-bar`。`ThoughtLevelCycleControl` 从既有目录强度派生最高档标记，不拥有另一份选择；Lexical 的正文/占位标记只供输入壳局部样式消费，不更改编辑和提交行为。
- 模块为现有 `ui`；浏览器回归位于 `web` 测试夹具。没有跨模块新接口、协议、运行时、队列、owner/lease 或远端恢复变更。

```mermaid
sequenceDiagram
  participant Catalog as 当前目标模型目录
  participant Draft as Composer draft
  participant Composer as ConversationComposer
  participant Shell as ChatPromptEditor / CSS
  Catalog-->>Composer: 当前目录（既有 Host 读取与 stale 防护）
  Draft-->>Composer: 当前完整 ModelSelection
  Composer->>Composer: 纯计算：当前模型目录档位索引 → 基础至最高强度
  Composer-->>Shell: modelEmphasis 0..1
  Note over Shell: CSS 火花 / reduced-motion 静态底光，无业务写入
  Shell->>Shell: beforeinput / paste 捕获 → 刷新最后输入时间，启动唯一 RAF
  Shell->>Shell: 加速/放大/增强对比（浅色加深、深色增亮）；750ms 回到当前档位基础值
  Note over Shell: 切档/关闭/减少动态效果/卸载取消旧帧，不能回写草稿
  Draft->>Draft: 用户下一次改选沿用既有唯一写入路径
  Note over Draft: 发送冻结、Desktop continuous 与手机 replayable 保持原语义
```

## 验收

1. 单元测试覆盖所有模型、显式/隐式 default、不同数量与自定义名称的档位、关闭/空/非法/无配置/单档、目录丢失/禁用和供应商隔离；每档均有基础效果且有效档单调增强，不修改输入选择或目录。
2. 真实 Composer 在普通模型上从 default 用键盘切至最高档，始终有火花且速度和底光逐级增强；降档减弱，发送冻结原 reasoningLevel 与 speed。
3. 切换未知自定义模型、旗舰和轻量模型时，相同目录/档位保持同一效果；新任务和已有会话一致。default 下真实输入同样可激发火花。
4. 七种主题、1280px 桌面、390/320px 触摸和英文大字号无溢出，装饰不遮挡输入或发送；输入壳切换前后几何一致。
5. 在不同模型上切换默认/低/高/最高档，验证基础底光、可见粒子数、大小及实际播放速率逐级增强，降低档位同步减弱。真实首字符、连续键入、中文组合输入、粘贴和删除均触发粒子速度/大小/对比的可见增强，停顿后恢复当前档位；不新增粒子或提交。减少动态效果取消正在进行的反馈且不允许后续旧帧复活，仅保留静态底光；恢复动态效果后输入可再次激发。
6. 执行定向单元、浏览器 E2E、`pnpm typecheck`、`pnpm lint`、变更架构检查和定向格式检查，记录真实结果与限制。
7. 对照参考的普通/最高档/可发送状态，检查稳定中性背景、无彩色焦点外框、紧凑垂直节奏、普通/强调控件层次和发送键反色。真实改选与键入后保留原参数冻结；浅色、深色和手机有有效键盘焦点，不遮挡工具条或正文。保存同状态的并排视觉比较及 `design-qa.md`。
8. 五种浅色主题逐张核对纸白/暖白表面与中性下沿，不出现高饱和彩色底光；最高档标签对比达标，真实键入时粒子加深、加速、放大，停顿恢复。深色保留原放射光及增亮反馈；主题切换不改变草稿、粒子数量和输入壳几何。

## 当前实现与验证（2026-10-20）

- 所有模型统一从基础强度到最高强度显示 Spark，包括显式 default、未指定、关闭及固定档位。删除旗舰系列/版本猜测与最高档准入，纯展示投影只读当前目标目录和 Composer 草稿；无目录、模型失效或禁用仍为 0。
- default/low/high/ultra 四档分别为 0.28/0.52/0.76/1，基础播放速率约 0.83/1.07/1.31/1.55，底光透明度等于档位强度。沿用原粒子、主题、输入激发和 reduced-motion/强制颜色语义，没有新增业务状态、协议或服务依赖。
- 单元 12/12、真实 Composer E2E 4/4 通过。浏览器在 1280/390/320px 下，对未知模型、旗舰和轻量模型分别遍历 default/low/high/ultra，验证实际底光、播放速率、尺寸单调增强且模型间同档一致；默认档键入同样激发火花，保留七主题、减少动态效果、冻结提交及下一草稿恢复场景。
- E2E 等待当前草稿派生强度和伪元素实际 opacity 到达目标值，避免将原生颜色过渡的中间帧误判为不递增；没有增加生产延时。档位用例提取至 composer-model-emphasis-cases.mjs，所有测试仍使用真实 Composer 和原服务夹具。
- pnpm typecheck、pnpm lint、定向格式与变更架构检查通过，架构 0 violations / 0 baseline / 0 new。变更位于 ui 纯投影、web 回归与规格，所有者及事件顺序沿用上图。
- 当前证据：.lcode/composer-all-levels/ 中的 default/ultra 截图为普通模型、同主题及相同几何；.lcode/composer-model-emphasis/ 中保存手机及七主题回归。视觉核对见 design-qa.md。Windows / Node 24.21.0 / Chromium，手机为触摸模拟；未覆盖真实系统输入法候选窗、手机远控恢复或 macOS/Linux 原生窗口。

## 浅色主题校正（2026-10-20）

- 运行时截图确认旧版给草木灰的中性品牌强制增加色度，并把 26% 彩色放射光铺在白底。浅色改为下沿 3.5% 中性层次、7% 中性边缘和原输入底色；火花限制色度至 0.09、光晕收窄为 2px / 30%。深色原色彩及 6px / 75% 光晕保持。
- 主题差异全部由输入壳的局部 CSS 变量表达；原 CSS 动画和唯一输入激发所有者不变。浅色键入 brightness 从 1 降至 0.75，白底对比增强；深色仍从 1 增至 1.9，速度、尺寸、档位映射与 750ms 复位保持。
- 先补充浏览器回归，确认旧实现在浅色饱和度/底光边界失败，再调整样式。最终 Composer 4/4、队列停靠 4/4 通过；五种浅色火花/最高档共用色对输入表面对比均至少 4.5:1，底光、边缘、真实输入及复位有实际样式断言。覆盖 1280/390/320px、七主题、减少动态效果、强制颜色及冻结提交。
- typecheck、lint、定向格式和变更架构检查通过，架构 0 violations / 0 baseline / 0 new。前后同状态截图及七主题图位于 .lcode/composer-light-theme/，结果见 design-qa.md；仍使用 Chromium 触摸模拟，未扩大到真实远端、系统输入法或原生跨平台验证。

## 5 档分层差异化特效升级（2026-12-02）

### 产品规则与性能底线

- 取代原先「关闭/低/二档开启均落到同一 0.28 单一圆点」的平淡映射，按当前模型 `optionSpecs.reasoningLevel.values` 的有序目录与 `isNoThoughtLevel` 映射为 5 个视觉可一眼区分的语义层级 `data-thought-tier="off | low | medium | high | peak"`（仍为纯展示投影，不按模型名/系列猜测，不新增业务状态）：
  - **`off`（强度 0）**：当用户显式选择关闭档（`off / disabled / none / false / ...`）或模型无效/禁用时，彻底停用输入框粒子、底光与流光特效，保持干净静默表面，零动画消耗。
  - **`low`（强度 0.28）**：`default / minimal / low` 首档或无思考配置模型，展示轻柔底边微晕与 8 颗缓慢上升的圆点微火。
  - **`medium`（强度 0.52–0.56）**：中等档位或二档开关（如 `disabled / enabled`）的 `开启` 态，展示清晰可见的主题底部光晕、1.5px 底边扫光条（`.composer-thought-sheen`）与 14 颗双尺寸稳态星流粒子。
  - **`high`（强度 0.76）**：高档位，展示底部+左下角双层缓呼吸极光（`.composer-thought-aurora`）、更明显的底边扫光与 19 颗明快粒子（混入静态菱形星屑 `data-shape="diamond"`）。
  - **`peak`（强度 1）**：多档模型的最高有效档（如 `xhigh / max / ultra`），展示双色调呼吸极光、1.5px GPU 旋转流光内嵌边框（`.composer-thought-rim`，由旋转静态 `conic-gradient` 底层与内层 `var(--color-input-focused)` 实心遮罩构成，**严禁 `mask-composite: exclude`**，且不改变输入壳自身 `borderColor` / `backgroundColor` / 尺寸几何），以及 24 颗含四角星芒（`data-shape="star"`）的全开粒子。
- **浅色主题（落晖黄等 5 种浅色主题）高质感与可读性**：
  - 保留中性输入卡片底色与外边框不染脏正文；中性浅色主题（如 `zai-light`）因原品牌色度为 0 保持中性无蓝晕，彩色浅色主题放宽色度上限至 `0.13`（仍确保粒子及最高档徽标对表面对比 ≥ 4.5:1），让底边微光、扫光细线与落晖/品牌星屑在暖纸底上清晰利落而不喧宾夺主；键入时浅色继续加深粒子并加速放大，深色继续增亮加速放大。
- **GPU 合成层性能红线（0% 空闲主线程 RecalcStyle）**：
  - 所有持续动画（`composer-spark-rise`、`composer-aurora-breathe`、`composer-sheen-sweep`、`composer-rim-spin`）的 `@keyframes` 仅动画化静态 `transform` 与 `opacity`，严禁在关键帧中引用 `var(--...)` 或动画化 `box-shadow` / `filter` / `background-position` / `clip-path`。
  - 装饰层均声明 `contain: strict` 与 `pointer-events: none`、`aria-hidden="true"`；空闲态无容器 `filter`、无常驻 `requestAnimationFrame`；窗口失焦（`html[data-lcode-window-focus="blurred"]`）、后台隐藏（`data-lcode-visibility="hidden"`）与设置页遮挡（`data-root-workspace-surface="inert"]`）统一暂停全部装饰动画；`prefers-reduced-motion` 停止全部动画与粒子、保留静态层次，`forced-colors` 隐藏全部装饰。

### 所有者与接口边界

- [composerModelEmphasis.ts](../packages/ui/src/v4/composer/composerModelEmphasis.ts) 新增纯投影 `resolveComposerModelEmphasisState(selection, view) -> { strength, tier }`（保留 `resolveComposerModelEmphasis` 返回 `strength` 兼容既有调用）。
- `ConversationComposer` 传入组合对象给 `ChatPromptEditor`（兼容 `number | ComposerModelEmphasisState`），后者挂出 `data-thought-tier` 与 `--composer-model-strength` 并将 `tier` 传给 `ComposerModelSparks`，无新增 store、协议或跨模块依赖。

### 验收场景补充

1. 单测覆盖 `off` 返回 `{ strength: 0, tier: "off" }`、二档 `[disabled, enabled]` 分别映射 `off (0)` 与 `medium (0.56)`、四档 `[default, low, high, ultra]` 分别映射 `low (0.28)` / `medium (0.52)` / `high (0.76)` / `peak (1)`、五档 `[off, low, medium, high, ultra]` 覆盖全部 5 档。
2. 性能静态回归单测验证全部新增 `@keyframes` 无 `var(--`、无重绘属性、无 `mask-composite: exclude`，且失焦/隐藏暂停规则覆盖全部装饰层。
3. 浏览器 E2E 覆盖 `off → low → medium → high → peak` 视觉层次递进、浅色 5 主题（含落晖黄）对比度 ≥ 4.5:1、深色主题、键入 750ms 激发与复位、`prefers-reduced-motion`、`forced-colors` 及输入壳几何不变，并核查各档截图。

## 2026-12-03 去除外圈旋转流光边框并温和增强内部微光与粒子

### 产品规则

- 按用户最新视觉反馈，**彻底移除**最高档（`peak`）围绕输入框外圈的旋转流光边框（删除 `.composer-thought-rim` / `.composer-thought-rim-rotor` / `.composer-thought-rim-mask` 及 `@keyframes composer-rim-spin`），保持主输入框外轮廓干净克制，与 `prompt-bar` 中性边框一致。
- **温和增强内部底边微光与粒子质感**：
  - 将内部极光层（`.composer-thought-aura`）、底光伪元素（`::before`）与粒子层（`.composer-model-sparks`）齐边贴合输入壳内侧（`inset: 0; border-radius: inherit`），消除原 1.5px 边框遮罩留下的底边缝隙。
  - 在严格遵守既有对比度（浅色 ≥ 4.5:1）、色度上限（浅色 `chroma <= 0.135`）与底光 alpha 上限（浅色 `::before` `<= 0.12`）的前提下，适度提升：
    - 内部底部微光（`.composer-thought-aurora` 与 `.composer-thought-sheen`）在 `high` 与 `peak` 档的层次感与柔和度（`peak` 档提供三点底部柔和极光与带静光晕的底边扫光，清晰区分于 `high` 档，同时不染脏浅色正文区）；
    - 上升粒子（`.composer-model-spark`）的基础存在感、静光晕与星芒/菱形双色点缀（保持 24 颗固定粒子、窄屏 16 颗与各档单调递增、以及键入 750ms 加速/放大/对比激发不变）。
- **GPU 性能红线保持不变**：仅保留 `composer-spark-rise`、`composer-aurora-breathe`、`composer-sheen-sweep` 三个静态 `transform` / `opacity` 关键帧，无 `var(--`、无逐帧重绘属性、无 `mask-composite: exclude`、空闲态无容器 `filter`；窗口失焦、隐藏与设置遮挡暂停规则同步清理已移除的 `.composer-thought-rim-rotor`，并在后台/失焦/遮挡态将装饰层 `will-change` 降回 `auto` 释放显存，同时在失焦/隐藏瞬间取消进行中的键入 boost `rAF`。

### 验收补充

1. `rendererAnimationPerformance.test.ts` 验证 `.composer-thought-rim` / `composer-rim-spin` 已彻底移除，且其余三个关键帧、容器 `contain: strict`、空闲无 `filter` 及失焦暂停规则全部合规。
2. `composer-model-emphasis.test.mjs` 验证全部档位 `hasRim === false`，`low → medium → high → peak` 仍保持 `glow` / `rate` / `scale` / 可见粒子数单调递增与 `sheen` / `aurora` / `diamond` / `star` 递进，全部 7 主题（含浅色 5 主题对比度/色度/边界约束）、1280/390/320px、键入激发与复位、`prefers-reduced-motion` 和 `forced-colors` 均通过。
