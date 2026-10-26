# Renderer 资源请求与设置通知收敛（2026-10-26）

## 已确认问题与范围

- 用户提供的日志包含重复文件图标请求失败、`lcode:settings-changed` 第 11 个监听器警告及隐藏侧栏仍有焦点的无障碍警告。这些日志不等于多处内存泄漏，也不能单独证明它们导致任务列表闪烁。
- 当前图标解析把未知扩展名直接当素材名；安装包和源码都没有 `source.svg`、`text.svg`、`mmd.svg`，已有 `document.svg`、`mermaid.svg`、`database.svg` 可以复用。
- 每个 `useSettings` 消费者各自订阅平台通知，即使读取同一 SettingService 也分别发起通知读回。已有组件卸载清理仍保留，不提高 EventEmitter 阈值来隐藏问题。

## 产品规则、所有者与边界

1. SettingService 继续唯一拥有设置数据与持久化；既有按服务实例隔离的 SettingsStore 继续拥有快照、读取中的 Promise 与 UI 订阅。
2. UI 的平台设置通知观察器只拥有连接生命周期：同一 IPlatformService 共享一个 `onSettingsChanged` 订阅；按 SettingService 身份去重读回。同一来源有多个组件时只执行一次读回，不混合本地与远端快照；不同窗口/平台互不共用通知。
3. 最后一个来源订阅者离开后删除该来源；最后一个平台订阅者离开后释放平台监听。清理幂等，重新挂载恢复一条监听。没有平台通知能力时不创建假订阅。
4. 通知发生于提交后；若有提交前的读取尚未结束，仍沿原 `afterPending` 规则等待并补一次读取，不能用旧结果完成本次通知。接收端不再次 `syncAppSettings`，不增加轮询、延时或写入路径。
5. 文件图标仅解析明确支持的文件名/扩展名映射。保留常见语言和配置文件图标；`.mmd`/`.db`/`.text` 分别复用 mermaid/database/document；未知后缀和点文件直接使用 document。映射目标必须同时存在于 Desktop/Web 现有素材目录，不新增重复 SVG。
6. 文件图标组件与 DOM 辅助函数复用同一解析；素材实际损坏时保留已有 document/data URL 回退，不以先请求不存在的路径作为日常类型识别。
7. 侧栏的任务面板和文件面板继续由 WorkspaceSidebar 拥有打开态与目标。隐藏面板使用原生 inert 排除焦点和辅助技术访问，不同时对尚有焦点的面板先设置 aria-hidden。保留现有滑动切换和文件浏览行为；不全局关闭 Radix 的焦点隔离。
8. 不修改 Host/Agent 任务状态、workspace identity、owner/lease、协议或持久化 schema；Desktop continuous 与手机 replayable 继续消费各自既有链路。宠物状态仍来自原会话投影，不增加宠物或任务列表订阅。

```mermaid
sequenceDiagram
  participant C as 多个设置/宠物/侧栏组件
  participant O as 平台设置通知观察器
  participant P as IPlatformService
  participant R as 原 SettingsStore（按 SettingService 隔离）
  participant S as 本地或远端 SettingService
  C->>O: 引用同一平台与服务
  O->>P: 首次引用才订阅通知
  S-->>P: 既有提交后的设置变化通知
  P-->>O: 一次通知
  O->>R: 每个不同服务只刷新一次
  R->>R: 若有旧读取，等待后按原规则补读
  R->>S: get
  S-->>R: 当前服务快照 / 失败
  R-->>C: 同源快照；失败保留最后可信值
  C->>O: 卸载引用
  O->>P: 最后引用释放监听
```

## 验收

- 至少 16 个真实 useSettings 消费者（含宠物显示设置）共享一个平台监听；反复增删组件不增加监听数；一次通知每个服务只 get 一次，全部卸载后监听数为 0。
- 本地与远端来源、不同平台、幂等清理与重挂载分别验证；挂起旧读取时通知仍能读到提交后的值；后台失败保留可信快照且可恢复。
- 文件图标映射的每个返回值在 Desktop/Web 现有 SVG 目录均可读取；日志中的扩展名、未知类型及 constructor 等原型同名值不能拼出无效路径。真实 FileDisplayInline/FileDisplayIcon/DOM 渲染不产生无效图标请求；文件行复用不串图标。
- 从项目打开文件树、返回任务，覆盖键盘焦点、1280px/390px、明暗与中英文；没有隐藏侧栏焦点的 aria-hidden 警告。无法复现的其他原生菜单警告单独报告。
- 执行针对性单测/E2E、根 typecheck、lint、changed 架构检查及改动文件格式检查。已安装客户端不自动替换；不把本次资源修复声明为已证实的内存泄漏或闪烁修复。

## 实现与验证

- 起点 changed 架构检查 baseline 0 / new 0；修改沿用现有未托管 ui/web 模块，未增加跨包依赖或协议。通知观察器只管理平台连接与引用；原 SettingsStore/SettingService 继续拥有快照、请求与持久化，事件顺序见上图。
- 先补回归并在旧实现复现：18 个真实 settings/pet 消费者注册 18 条平台监听，图标映射把 mmd 作为素材名，浏览器存在无效资源请求。旧侧栏用例还引用了已不显示的空工作树标题入口，已改为当前整理菜单中的专注选择。
- Node 按 mise.toml 使用 24.21.0。4 项单测通过：平台/来源去重、幂等清理与重新挂载、常见映射、原型同名值，以及对两端现有 1146 个 SVG 名称派生后缀的有效性检查。
- 24 项浏览器回归通过：新增设置通知与三种文件图标展示场景，原设置迁移、提交前旧读取、并发 afterPending、接收端不回环、读取失败恢复，以及 SSH/WSL/Docker 来源隔离与 attachment 换代、侧栏文件浏览。18 个消费者收敛为 1 条平台监听；一次通知每个来源只读一次；三次卸载/重挂载均释放至 0 并恢复至 1。图标请求零失败，复用文件行正确换图标。
- 侧栏 1280px 中文暗色与 390px 英文亮色均验证：有焦点时返回/打开面板不出现 Blocked aria-hidden，隐藏文件面板不保留焦点。日志中无法确定操作入口的另一条通用菜单警告未单独复现，未对共享 Radix 组件增加猜测性修补。
- Windows 原生宠物显示位置回归 1 项通过：五种模式、主会话/快捷对话/独立桌宠的呈现交接、无占位、实时切换和刷新恢复保持有效。没有切换或重启用户正在运行的安装版；未在 macOS/Linux 实机测试。
- 根 pnpm typecheck、pnpm lint 通过；新浏览器夹具的独立类型检查 0 诊断。最终 changed 架构 baseline 0 / new 0，目标文件格式与 diff 空白检查通过。
- 生产改动位于 ui 模块的 4 个文件（+100/-12，净增 88 行），新增通知观察器不持有设置业务状态；测试/spec/忽略规则只为保存永久回归。无关的 specs/desktop-session-switch-memory-investigation.md 保持原样。
