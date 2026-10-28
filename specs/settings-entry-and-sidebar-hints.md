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
