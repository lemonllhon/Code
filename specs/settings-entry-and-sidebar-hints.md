# 设置入口与侧栏空提示（2026-10-28）

## 原因与产品规则

- 设置按需加载期间，Root 会立即隐藏底层工作区；原 loading 没有背景，html/body/root 又保持透明，因此 Windows Acrylic 等原生窗口底层会短暂露出。设置切换不增加模糊、淡入或人为等待；loading 必须以不透明的当前主题背景填满内容区域。
- 保留共享 SettingsPage lazy 边界。设置齿轮收到 pointer enter 或键盘 focus 时预加载同一模块；不预先挂载设置页、不读取设置业务数据、不切换导航。点击仍立即走既有回调，不等待预加载；已加载模块由浏览器模块缓存复用。
- 预加载失败不产生未处理拒绝，也不阻断后续点击；真正打开失败仍由原错误边界处理。返回工作区按钮不触发设置预加载。
- ControlHintTooltip 的标题为 undefined/null/false/空白字符串，且描述和快捷键均为空时，直接呈现原触发器，不创建 Radix Tooltip 或空气泡。已有 className/ref 合并保持有效。
- 新建任务可用时没有额外悬停提示；不可用目录的原因提示继续展示，禁用时不能新建任务。有效的标题、描述或快捷键提示保持原行为。

## 状态所有者与边界

TabStore 继续唯一拥有设置导航状态；SettingsPage 模块加载沿用浏览器模块缓存，LazySettingsPage 仍拥有局部 Suspense 边界。WorkspaceSidebar 将预加载回调注入 Footer 的设置意图接口，Footer 只发出 pointer/focus 意图，不导入设置加载入口，避免 SettingsPage → Footer → LazySettingsPage → SettingsPage 的循环依赖。ControlHintTooltip 只派生是否存在提示内容，Radix 继续拥有有效提示的打开状态。不新增业务状态、计时器、服务接口或跨包依赖；Desktop continuous 与手机 replayable 无协议变更。

```mermaid
sequenceDiagram
    participant U as 鼠标 / 键盘
    participant F as 现有设置按钮
    participant M as 浏览器模块缓存
    participant T as TabStore
    participant L as LazySettingsPage
    U->>F: 移入 / focus
    F->>M: import 同一 SettingsPage（不挂载）
    U->>F: 点击
    F->>T: 既有 openSettingsTab
    T->>L: 显示设置
    alt 模块尚未就绪
        L-->>U: 不透明主题 loading
        M-->>L: 模块加载完成
    end
    L-->>U: 设置内容；底层工作区实例和草稿保持
```

## 远程设备入口不增加悬浮返回按钮（2026-10-31）

- 无论直接打开设置，还是从项目配置的“管理远程设备”进入，设置顶部都不显示“返回项目配置 / Return to project setup”悬浮按钮；切换其它设置项、返回工作区后重新打开也不显示。
- 项目入口仍通过 `setPendingSettingsSection("remoteDevices")` 和 TabStore 的 `openSettingsTab` 打开远程设备。返回沿用 SettingsPage 的“返回工作区”入口与原 `onBack`，不在 Root 保存另一份来源 tab ID。
- TabStore 继续拥有导航状态，原工作区组件拥有项目表单草稿；打开设置只暂停表单交互，不卸载草稿。设备配置、连接、失败与重试仍归原设备管理和 Host owner，不因移除按钮改变。
- 验收覆盖：项目名称和目录草稿 → 管理远程设备 → 切换其它设置项 → 原返回工作区入口 → 草稿完整保留；再次进入设置仍无悬浮返回按钮。浏览器覆盖桌面和 390px、中英文、明暗主题，连接仍使用受控夹具，不涉及真实设备。

```mermaid
sequenceDiagram
    participant P as 原项目表单（草稿 owner）
    participant T as TabStore（导航 owner）
    participant S as SettingsPage（设置项 owner）
    P->>T: 管理远程设备：原 pending section + openSettingsTab
    T->>S: 打开远程设备，暂停原表单交互
    S->>S: 切换其它设置项，无悬浮返回按钮
    S->>T: 原“返回工作区”onBack
    T-->>P: 激活原 workspace identity，恢复草稿
```

### 本次实现与验证

- 已确认原因是 Root 保存来源 tab 后，为所有设置项渲染同一个悬浮按钮。删除该局部状态和按钮，生产改动仅属 ui 模块，新增 1 行、删除 15 行，净减 14 行；Web 侧仅更新测试和夹具。导航仍归 TabStore，不改变服务接口、连接 owner 或远程事件顺序。
- 真实 Root 的旧按钮静态回归先失败、修改后通过；混合设备回归最终 4/4 通过，其中新增交互场景覆盖 8 种宽度/语言/主题组合，每种两次进入设置、切换设置项及返回后保留项目名称和目录草稿。夹具改用真实 LazySettingsPage 和 TabStore，原混合项目保存/编辑与手机目录取消回归也通过。
- Node 24.21.0 下最终根 `pnpm typecheck`、`pnpm lint`、changed 架构检查、目标文件格式和 diff 检查通过；架构 violations / baseline / new 均为 0。首次类型检查遇到同时更新中的其它本地迁移文件错误，后续复查通过；保留这些与本次无关的改动。浏览器使用隔离服务夹具，未替换安装包或连接真实设备。

## 验收

1. 真实 WorkspaceSidebar 在 1280px/390px、中英文、明暗主题中：新建任务悬停后没有空 tooltip，点击仍只创建一次；目录不可用时仍显示本地化原因且创建数保持 0。
2. 真实共享 tooltip 验证空字符串/undefined/null/false/空白内容均不产生 portal；有效标题、描述和快捷键继续显示。
3. 使用真实 LazySettingsPage、WorkspaceSidebarFooter 与生产 CSS，显式拦住 SettingsPage 模块请求：点击后 loading 的背景 alpha 为 1、覆盖完整区域、没有 filter/backdrop-filter/切换动画；放行后真实设置页可用。
4. 首次移入或 focus 设置齿轮会在点击前请求模块，重复意图复用同一模块；提前加载不导航、不挂载设置页，返回按钮不预加载。返回后草稿和工作区挂载计数不变。
5. 执行相关 E2E、根 pnpm typecheck（8 GiB 堆）、pnpm lint、changed 架构检查与目标文件格式检查。Windows 本机验证不冒充 macOS/Linux 或手机原生实机验收。

## 实现与验证

- 起点与结束的 changed 架构检查均为 violations 0 / baseline 0 / new 0。生产改动只涉及现有 ui 模块的 LazySettingsPage、WorkspaceSidebar、WorkspaceSidebarFooter、ControlHintTooltip，合计 +28/-5（净增 23 行），不新增跨包边界或状态所有者。
- 修复前真实浏览器验证：1280px/390px 的可用目录悬停均产生一个空气泡；设置 8 个尺寸/语言/主题组合和 2 个无工作区场景的 fallback 背景 alpha 均为 0；hover/focus 均未提前请求模块。
- 修复后 17 个新增交互场景全部通过：13 个设置入口场景和 4 个侧栏提示场景。慢加载期间背景 alpha 为 1、填满视口、无 filter/backdrop-filter 或切换动画；真实设置内容、返回草稿、挂载次数 1、模块缓存复用、hover/focus 先加载不导航均验证。
- 原有 Electron 按需加载回归 1 项、文件树回归 5 个子场景通过，包含冷会话、工作树、挂起读取、同路径远端与断连隔离。新增 tooltip 单测 2 项和原 footer 单测 4 项通过；footer 旧 DOM 桩补齐当前主题投影需要的 style.removeProperty。
- 根 pnpm typecheck（8 GiB 堆）和 pnpm lint 通过，目标文件格式检查及 git diff --check 通过。新增浏览器回归使用 Node 24.21.0；本机直接 pnpm 的 Volta shim 使用 24.14.1，随后显式将 Node 24.21.0 传入 pnpm 并修正子进程 PATH，根检查在固定版本下也通过。
- Windows 本机独立浏览器页面完成悬停与设置内容外观核对，没有操作或替换安装版客户端。未进行 macOS/Linux 原生毛玻璃或实体手机验收；首次冷加载仍可显示本地化 loading，预加载不承诺消除所有加载时间。

## Tooltip 超长无空格内容防越界与工具摘要行收缩加固（2026-12-03）

### 原因与产品规则

- 现场截图复现：悬停在折叠态 `Bash` 实时摘要行时，`ControlHintTooltip` 的外层 `TooltipContent` 为 `inline-flex` 且设置 `max-w-[min(28rem,calc(100vw-1rem))]`（448px），但直接 flex 子项 `<span>` 缺少 `min-w-0` 且使用 `break-words`（`overflow-wrap: break-word`）覆盖了父级 `[overflow-wrap:anywhere]`。按 CSS Sizing 规范，`break-word` 不会收缩 `min-content` 宽度，导致包含长无空格 Windows 路径的命令把子项撑宽至约 590px 并横向冲出白色气泡右边框。
- `ControlHintTooltip` 约束：
  - 无描述分支（`max-w-[min(28rem,calc(100vw-1rem))]`）的标题 `<span>` 必须声明 `min-w-0` 与 `[overflow-wrap:anywhere]`，并保留 `whitespace-pre-line`，移除覆盖 `anywhere` 的 `break-words`；短提示仍按 `w-fit` 自适应内容宽度，带快捷键时快捷键保持 `shrink-0` 不被挤压。
  - 有描述分支（`max-w-72`）的标题容器与标题/描述 `<span>` 同样声明 `min-w-0` 与 `[overflow-wrap:anywhere]`，避免长无空格标识符溢出。
- 同类组件加固：
  - `ToolLayout` 失败态 `statusTooltip` 的 `TooltipContent` 限制为 `max-w-[min(24rem,calc(100vw-1rem))]`，内层 flex 容器声明 `w-full min-w-0`，错误文案 `<span>` 使用 `[overflow-wrap:anywhere]` 替代 `break-words`，兼顾桌面与 390px 手机视口。
  - `ToolSummaryRow` 的 `action` 与非折叠（`canToggle === false`）渲染分支与 `canToggle === true` 对齐补齐 `min-w-0`；保持既有 `LiveToolSummary` 对 `Bash` 命令的展示契约不变。

### 状态所有者与边界

- 仅修改 `ui` 模块展示组件（`ControlHintTooltip.tsx`、`ToolLayout.tsx`、`ToolSummaryRow.tsx`），不新增状态、协议、服务接口或跨包依赖；桌面 `desktop-continuous` 与手机 `web-remote-replayable` 行为一致。

### 验收

1. 单测验证 `ControlHintTooltip`（无描述长路径、带快捷键、带描述）与 `ToolLayout` 失败提示均输出 `min-w-0` 与 `[overflow-wrap:anywhere]` 且不含 `break-words`。
2. 真实 Chromium 浏览器测试在 1280px 与 390px 视口下悬停超长无空格 Windows 路径命令，断言 `tooltip` 子文本 `getBoundingClientRect().right <= tooltip.getBoundingClientRect().right + 0.5` 且 `tooltip.scrollWidth <= tooltip.clientWidth + 1`，气泡自身不超出视口右边界。
