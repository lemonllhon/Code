# Composer 思考档位滑块

## 产品规则

- Windows 动画 AVIF 壁纸下，最高档图标的缩放/发光只作用于独立 HTML 包装层，不直接对 SVG 叠加滤镜和循环变换。浮层隔离自身绘制，不能使工作区背景在壁纸与主题底色之间切换；保持既有脑形、微光、像素流、减少动态效果及档位提交规则。此修复与壁纸合成边界见 `appearance-wallpaper.md`。

- 聊天 Composer 的思考级别入口使用紧凑 Popover：标题、当前档位、两端取舍提示、脑形滑块和离散刻度。多档滑块下方不显示 `default / 低 / 中 / 高 / 极高` 等档位文字或按钮，也不显示“拖动、点击或用方向键调整”等操作提示，当前档位由顶部标签与滑块 `aria-valuetext` 表达。
- 档位值、顺序、别名及默认值全部沿用当前模型目录和 `thoughtLevelOptions`，不增加 Galaxy 或推荐档，不根据名称重排。关闭、极低、低、中、高、极高、最高、极致、开启及供应商自定义名称均按实际声明呈现。
- 拖动、点击轨道、方向键与 Home/End 走同一个 `onValueChange` 接口；跨越离散刻度才更新受控草稿。同一档位不重复发送变更。浮层在改选后保持打开，可用 Escape 或点击外部关闭。单档目录的失效值保留明确选择唯一合法档位的按钮，此时不渲染滑块。
- 单档模型保持静态档位，不创建可拖动入口；无目录不渲染；未选择或失效值显示原有占位/失效文案与零强度，不能写回首档。用户仍可明确选择第一档。
- 多档模型的低强度使用弱填充，中高强度逐步增加密集像素方块，形成向脑形手柄流动的连续能量带。像素按多行网格独立分布，不以简单取模生成斜线；亮度、运动速度和显露密度随目录强度增强。最高强度的脑形图标和光晕轻微呼吸。关闭值不产生填充或粒子。粒子限于浮层内部，不遮住文字、不越出轨道；不解释供应商预算或承诺模型更聪明。
- 滑轨、填充和粒子区域与脑形手柄同高（36px），共用组件内的尺寸常量；垂直中心对齐。44px 操作区保留触摸余量，水平端点按手柄半宽内缩，防止边缘裁切。离散刻度保留在轨道下方，不为已移除的档位文字和操作提示预留空行。
- 颜色使用既有 brand、foreground、surface、border 等语义 token，适配暗夜黑、草木灰、落晖黄、天空蓝、远山绿、朱砂红、烟墨紫及跟随系统，不复制主题色板或新增主题写入。
- 手柄位置、填充长度及像素显露边界在档位变化时短暂平滑过渡；拖动时缩短过渡以跟手，不延迟草稿写入，不增加连续业务档位或第二份选择。CSS 像素带循环仅在已打开浮层内执行，无 React 定时器。
- 工具条触发器和浮层标题为当前目录中全部本地化档位标签预留同一宽度。普通档位切换不能改变触发器、浮层或轨道的位置和尺寸；不通过延时、固定屏幕坐标或第二份锚点掩盖布局变化。重排目录、切换语言/模型或调整窗口尺寸仍按实际布局响应。
- `prefers-reduced-motion` 关闭像素流、呼吸及所有过渡，保留网格像素的静态显示与控件几何。主题变化不重置档位或重挂浮层。
- 桌面和手机 Web 共用组件；320px 窄屏、大字号及中英文标签保持可操作，不水平溢出。滑块提供名称、当前档位 `aria-valuetext`、可见键盘焦点及触摸命中区域。桌面关闭恢复 Composer 焦点，触摸手机关闭不弹出输入键盘。

## 所有者、接口与边界

- Provider Registry / ModelSelectionView 拥有模型支持的档位目录；既有 Composer draft 仍是下一次提交选择的唯一所有者。
- 滑块只是目录索引到原始字符串值的 UI 投影，不持有另一份已接受选择，不访问 Repo、平台桥接或 Service。
- `ThoughtLevelCycleControl` 增加可选 `interactionMode="slider"`，仅 Composer 接入；原有 select/cycle 调用保持原接口和提交语义。
- 复用共享 `components/controls/Slider` 的受控值和连续变更，按需扩展脑形手柄、样式及可访问属性；白板画笔粗细的默认外观、范围和连续更新保持原契约。
- 主题仍经 `setTheme -> applyTheme -> CSS tokens` 投影；Popup 开关仍由 Composer `activeConfigPicker` 管理，内部不新增主题或选择 store。

```mermaid
sequenceDiagram
  participant Catalog as 模型目录
  participant UI as 思考滑块
  participant Draft as Composer draft
  participant Host as 既有有效选择读取
  participant Runtime as CommandInbox / Runtime
  Catalog-->>UI: 当前模型的有序合法档位
  Draft-->>UI: 当前 reasoningLevel（受控）
  UI->>Draft: 拖动/点击/按键跨刻度，原有 onSelectThought
  Draft->>Host: 既有目录校验，保留 workspaceIdentity 和陈旧输入防护
  Draft-->>UI: 返回新值，浮层保持打开
  Note over UI,Draft: CSS 强度和粒子由受控选择派生，无定时提交或第二份选择
  Draft->>Runtime: 用户发送时冻结完整 ModelSelection
  Note over Runtime: Desktop continuous / 手机 replayable 继续复用同一 owner、lease 和队列
```

## 失败与迁移边界

- 目录/Host 读取失败仍按现有规则阻止未经校验的提交，滑块不编造档位、预算或请求结果。
- 切换模型时按目标目录重建刻度并复用现有最高档初始化和 stale 防护；不把旧模型索引当作目标模型原始值。
- 本次不改变协议、会话持久化、速度选项、owner/lease、远程路由或运行中的冻结请求。

## 验收场景

1. 桌面拖动跨越关闭到极致的真实档位，标题、刻度、脑形手柄和草稿同步；无 Galaxy/推荐标记。实际 DOM 中滑轨与手柄高度及垂直中心一致，粒子区域同高，拖动端点不裁切。
2. 配置自定义名称或非典型顺序，拖动/键盘/点击轨道都严格返回目录原值与原顺序。多档浮层没有档位文字按钮及底部操作提示，顶部当前档位与 `aria-valuetext` 随选择同步。
3. 单档静态、无档隐藏、禁用不可打开；无效/空值不自动变首档，明确点选第一档可恢复。
4. 箭头、Home/End、Escape、键盘焦点恢复及 Ctrl+T 沿用一致档位和关闭语义。
5. 320/390px 触摸拖动、英文和 20px UI 字号不溢出；多档滑块下方均无档位文字按钮；关闭不自动聚焦手机输入框。
6. 七种主题与跟随系统在浮层打开时更新颜色，原始值保持；减少动态效果停止像素动画但几何一致。
7. 真实 Composer 在桌面/手机改选后发送，Submission 冻结选中的 reasoningLevel 和既有 speed；复用画笔 Slider 的范围和连续回调回归通过。
8. 实际执行目标浏览器 E2E、`pnpm typecheck`、`pnpm lint` 和变更架构检查；记录环境限制与真实失败。
9. 同一最高档停留时，两个时刻的轨道像素画面和实际位移不同，而草稿没有写入；减少动态效果后能量带停止。跨档切换时手柄和填充有过渡，拖动与关闭仍保持原受控契约。
10. 右对齐入口及真实 Composer 在 Low、Medium、Extra high 等不同长度标签之间连续切换，按钮、浮层与轨道的 x/width 保持一致；所有主题和手机布局仍通过。

## 实施与验证（2026-10-13）

- 涉及模块为 ui 与 web 测试夹具；选择仍由 Composer draft 持有，滑块事件沿用图中的原有写入与冻结路径。拖动回调通过最新只读投影消除 Mantine 同次手势的旧闭包，目录变化重挂 Slider 以取消旧手势，主题变化不重挂。
- `node --test test/thought-slider.test.mjs test/model-speed.test.mjs` 在 web 包运行：20/20 通过；最终调整英文大字号标签换行后，滑块套件 11/11 复跑通过。覆盖拖动往返与重复事件、合法/失效/单档、键盘、主题、减少动态效果、触摸、画笔回归及真实 Composer 提交。
- Windows、Node 24.21.0（按 mise.toml 通过临时 npm runtime 运行）、pnpm 10.34.6、Chromium。验证共享 Renderer 和手机浏览器模拟；未运行 macOS/Linux 原生窗口或真实手机远控恢复。
- 最终 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 均通过；架构 0 violations / 0 baseline / 0 new；本次文件定向格式检查通过。截图在 `.lcode/thought-slider/`。
- 首版 14 个文件净增 868 行（包含规格、浏览器夹具与测试）；保留既有无关本地改动，没有修改协议、主题注册表、运行时 owner 或提交顺序。

## 滑轨高度调整（2026-10-13）

- 按用户反馈，滑轨从 14px 增至 36px，与脑形手柄同高；粒子区域同步加高，水平端点使用同一尺寸的半宽。选择所有者、事件顺序及公共接口保持原契约。
- 滑块浏览器 E2E 11/11 通过，新增实际 DOM 同高及中心对齐断言；Node 24.21.0 下 `pnpm typecheck`、`pnpm lint`、定向格式检查通过，架构仍为 0 violations / 0 baseline / 0 new。
- 本轮涉及 ui、web 测试及对应规格共 4 个文件，净增 23 行；已验证七种主题及 320px 英文大字号布局，并复核深色、浅色与手机截图。

## 像素流与浮层稳定性（2026-10-13）

- 已确认旧动效只有 48 个固定位置像素的透明度变化，线性取模产生斜线；右对齐英文入口由 Low 切到 Extra high 时触发器变宽，浮层横移约 37px。改为独立网格、双份 CSS 位移循环、强度渐进显露与最高档呼吸；目录标签通过 CSS grid 预留最大宽度，受控选择和事件顺序保持原契约，没有增加锚点状态或计时写入。
- Windows / Node 24.21.0：滑块及动效 E2E 16/16、指定 `packages/ui/tsconfig.json` 的 RollingToolbarLabel 回归 2/2 通过；`pnpm typecheck`、`pnpm lint`、9 个文件的定向格式检查通过；架构 0 violations / 0 baseline / 0 new。本轮 ui、web 测试及规格共 9 个文件净增 346 行。
- 比较实际像素画面与位移、手柄中间位置及桌面/手机跨档几何，入场测试等待真实 Radix 动画结束，没有放宽断言或增加固定延时。动效录屏为 `.lcode/thought-slider/thought-slider-motion.webm`（368×360，约 10 秒），峰值画面为 `flow-peak.png`。

## 隐藏滑块下方档位文字（2026-10-19）

- 多档浮层移除轨道下方的档位文字按钮及底部操作提示，保留顶部当前档位和刻度；同步清理无调用的中英文提示文案。单档失效值仍可明确选回合法值。选择继续由 Composer draft 持有，接口与事件顺序沿用上图。
- `node --test packages/web/test/model-speed.test.mjs`：12/12 通过，覆盖 1280/390/320px、手机触摸选档、中英文及英文 20px UI 字号、键盘选档和真实 Composer 冻结提交；原有速度菜单回归通过。手机夹具补充标准 viewport 声明，截图位于 `.lcode/thought-slider/labels-removed-*.png`。后续回归同时断言中英文底部操作提示均不显示。
- `pnpm typecheck`、`pnpm lint`、本轮四个文件的格式及 diff 检查通过；`pnpm architecture:check --changed` 为 0 violations / 0 baseline / 0 new。验证环境为 Windows / Node 24.21.0 / Chromium，手机使用浏览器模拟。

## Composer 供应商与思考级别合一（2026-12-02）

### 产品规则

- 聊天 Composer 工具条不再并排渲染独立的模型触发器和思考级别触发器，改为在单个 `ModelConfigSelect` 触发器与同一份下拉浮层内统一呈现：
  - **统一触发器**：左侧展示当前供应商/模型名称（沿用既有前缀响应式收起与截断），右侧在同一按钮内以轻量分隔展示当前思考档位（脑形图标，最高有效档为 Sparkles 图标与 `--composer-spark-color`，搭配定宽预留的 `RollingToolbarLabel`）。档位调高时显示对应本地化档位（`极低/低/中/高/极高/最高/极致`，双档开关模型显示 `开启`），关闭时显示 `关闭`；模型无思考档位时不渲染思考徽标；窄屏或图标紧凑模式下收起文字，仅保留紧凑图标。
  - **统一浮层与紧凑嵌入式思考区**：上方为既有供应商/模型选择列表（含子菜单、窄屏展开、连接方式、计费与能力徽标，长列表独立纵向滚动），中间为分隔线与紧凑嵌入式思考级别滑块区，底部为分隔线与「管理模型」入口（固定可见，不被长供应商列表挤出视口）。
    - 嵌入式浮层宽度收敛为 `w-max min-w-56 max-w-[min(20rem,calc(100vw-2rem))]`，避免固定 `w-80` 拉宽整张供应商菜单；
    - 嵌入式思考区（`embedded=true`，标记 `data-embedded="true"`）省略独立 Popover 中的「更快响应 / 更深入思考」副标题行，标题与当前档位采用 `text-ui-sm`，内边距与间距收紧为 `px-2 py-1.5 gap-1`，滑轨、粒子区域与脑形手柄同步缩紧至 `24px`（外容器 `30px`，圆角 `7px`，手柄图标 `14px`），在保持精确拖动、触摸命中、刻度与粒子动效的同时显著缩小纵向与横向占地面积；独立 `ThoughtLevelSliderPopover` 保持原 `w-80` 与 `36px` 契约不变。
- 交互语义保持明确边界：
  - 点击模型项：按原有路径更新草稿模型并立即关闭浮层。
  - 拖动/点击思考滑块轨道或按方向键、`Home`/`End`：按原有 `onSelectThought` 更新草稿思考档位，**保持浮层打开**且不触发菜单焦点抢占；按 `Escape` 或点击外部关闭浮层并沿用原焦点恢复策略（桌面回焦输入框，触摸手机不弹出软键盘）。
  - 单档模型在浮层内显示静态档位（无拖动滑块），单档失效值保留明确选回合法值的按钮，无思考档位模型不显示思考区块。
  - 快捷键沿用原命令：`Ctrl+M` 打开合一浮层，`Ctrl+T` 直接循环思考档位并刷新触发器内联档位与 Spark 强度。
- 非 Composer 调用方（Workflow、Automations、Subagents、`ThoughtLevelCycleControl` 独立用法）保持原组件契约与外观，不受本次合一影响。

### 所有者与接口边界

- 单一状态所有者不变：`ModelSelectionView` 拥有模型与档位目录，Composer draft（`useDraftConfigControl`）拥有下一次提交的完整 `ModelSelection`，`activeConfigPicker` 以 `"model"` 统一管理合一菜单的开关排他。
- 展示目录与提交校验解耦：`useDraftConfigControl` 维护无输入稳定目录 `modelCatalogRead / modelCatalogView`（仅随目录本身更新）与带草稿选择输入的 `modelSelectionRead / modelSelectionView`（专用于提交门禁 `createComposerSubmissionConfig`）。会话时间线 `rowContext`（含所有 `modelChange` 分隔线名称解析）、模型切换提示与工具条菜单状态必须消费稳定目录 `modelCatalogView / modelCatalogRead`，避免滑动思考滑块引起 `modelSelectionRead` 短暂 `loading → null` 导致全会话分隔线回退原始 provider ID 闪烁或整树重渲染。
- 抽取共享纯展示组件 `ThoughtLevelSliderContent`（与派生工具 `resolveThoughtLevelPresentation`）供独立 `ThoughtLevelSliderPopover` 与 `ModelConfigSelect` 的可选 `embeddedSection` 插槽共同复用，避免维护第二份滑块实现或第二份选择状态。
- `ModelConfigSelect` 仅新增可选 `embeddedSection` 插槽（不感知思考业务状态），无插槽时保持原紧凑菜单宽度与布局。

### 验收场景

1. Composer 工具条仅渲染一个模型/思考合一按钮（无独立思考按钮），点击后同一 `dropdown-menu-content` 同时包含供应商列表、思考滑块与「管理模型」。
2. 在合一浮层内用指针拖动、点击轨道、触摸拖动及键盘方向键/`Home`/`End` 切档，草稿 `data-thought`、标题与触发器内联档位同步更新，浮层保持打开且焦点不离开 `role="slider"`；按 `Escape` 关闭并按桌面/手机规则处理焦点。
3. 在同一浮层内切换模型立即生效并关闭浮层；切换至无思考档或单档模型时思考区按规则隐藏或静态展示。
4. `Ctrl+M` 打开合一浮层，`Ctrl+T` 循环思考档位；最高档内联触发器显示 Sparkles 与主题强调色，跨档不改变触发器/浮层/滑轨几何。
5. 1280px、390px、320px（含英文 20px 字号）、七种主题与 `prefers-reduced-motion` 下无横向溢出，提交时冻结正确的 `providerId`、`modelId`、`reasoningLevel` 与 `speed`；独立滑块、壁纸隔离与非 Composer 表单回归保持通过。
6. 嵌入式思考区相比独立 Popover 显著缩紧（桌面端高度显著收紧、不显示「更快响应 / 更深入思考」副行、滑轨与手柄保持 24px 同高且浮层宽度紧贴供应商列表）；触发器内联档位在调高时准确展示对应档位文案（`低`/`中`/`高`/`极高`/`极致`/`开启`），关闭时展示 `关闭`，跨档不引起浮层宽度抖动。

### 实施与验证记录（2026-12-02）

- 变更文件集中在 `packages/ui`（`ThoughtLevelSliderContent.tsx`、`ThoughtLevelSliderPopover.tsx`、`ThoughtLevelCycleControl.tsx`、`ModelConfigSelect.tsx`、`V4ComposerToolbar.tsx`、`promptBarSurface.css`）与 `packages/web/test`（`conversation-send.tsx`、`unified-model-thought-picker.test.mjs`）；唯一状态所有者与既有写入路径保持不变。
- 实测通过：
  - UI 单元测试（`useComposerToolbarFit.test.ts`、`RollingToolbarLabel.test.tsx`）：9/9 通过；
  - 浏览器 E2E：`thought-slider.test.mjs` + `model-speed.test.mjs`（43/43 通过）、`composer-model-emphasis.test.mjs` + `remote-provider-models.test.mjs`（13/13 通过）、`subagent-speed.test.mjs`（2/2 通过）、新增 `unified-model-thought-picker.test.mjs`（4/4 通过，覆盖 1280/390/320px、中文/英文 20px、落晖黄与暗夜黑、拖动/触摸/键盘/快捷键、单档与无思考档模型）；
  - `pnpm typecheck` 全仓通过；本次变更文件 `oxlint`（0 warnings / 0 errors）、`oxfmt --check` 与 `pnpm architecture:check --changed`（0 violations / 0 baseline / 0 new）全部通过。
- 环境与既有项如实说明：
  - `wallpaper-thought-interaction.test.mjs` 需拉起 Electron 原生进程，在当前无桌面会话测试环境中启动失败未完成；
  - 全仓 `pnpm lint` 仍受工作区既有无关未提交产物 `packages/desktop/.iced-host/` 与既有脏文件 `packages/web/test/conversation-reading-preview.test.mjs` 影响报错，与本次改动无关。

### 嵌入式紧凑收紧迭代（2026-12-02）

- 变更文件：`packages/ui/src/chat-input-toolbar/thoughtLevelPresentation.ts`（拆分纯推导以保持单文件 ≤ 400 行）、`ThoughtLevelSliderContent.tsx`、`thoughtLevelSlider.css`、`ModelConfigSelect.tsx`、`packages/web/test/unified-model-thought-picker.test.mjs`、`specs/composer-thought-slider.md`。
- 实测通过：
  - UI 单元测试（`useComposerToolbarFit.test.ts`、`RollingToolbarLabel.test.tsx`、`composerModelEmphasis.test.ts`）：16/16 通过；
  - 浏览器 E2E：`unified-model-thought-picker.test.mjs` + `thought-slider.test.mjs` + `model-speed.test.mjs`（47/47 通过，实测断言嵌入式高度 ≤ 74px、浮层宽度 ≤ 264px、滑轨/手柄/能量带同为 24px、无副行文案、跨档宽度不抖动以及触发器 `高`/`极致`/`关闭`/`低` 文案同步）、`composer-model-emphasis.test.mjs`（4/4 通过）、`subagent-speed.test.mjs`（2/2 通过）、`remote-provider-models.test.mjs`（单独复跑 9/9 通过）；
  - `pnpm typecheck` 全仓通过；本次变更文件 `oxlint`（0 warnings / 0 errors）、`oxfmt --check`、`pnpm architecture:check --changed`（0 violations / 0 baseline / 0 new）全部通过；全仓 `pnpm lint` 仅存在既有 `.iced-host/` 与 `conversation-reading-preview.test.mjs` 报错。
