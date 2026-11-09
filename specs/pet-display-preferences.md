# 宠物显示位置

## 规则与所有者

- 设置 → 桌面宠物的“显示位置”：全部（旧配置默认）、仅快捷对话、仅桌面、关闭。“仅会话”已移除：主会话（含新建会话页）不再呈现宠物，宠物只出现在快捷对话和独立桌宠。保存后立即生效，并沿本机 base SettingService 的 AppSettings 持久化与现有窗口同步路径传播；远程 workspace 不读取或写入远端 Host 的同名偏好。
- 字段为 `desktopPetDisplayMode: all | quick | desktop | off`，完整设置缺省为 all，patch 只允许合法枚举且不为缺省补默认值；旧持久化值 `conversation` 在 shared 设置 schema 边界冷读迁移为 `off`（仅会话用户从未选择桌面或快捷呈现，移除该表面后不擅自点亮新表面，也不让整份设置解析回退默认）。SettingService 继续是唯一写入所有者；不增加 localStorage、宠物库配置或 Main 业务状态。
- 关闭只停止呈现，不删除下载或清除 activeId。主会话（含新建会话页）不挂载宠物 runway、宠物操作栏或快捷对话入口，也不保留占位高度。宠物市场由设置页和独立桌宠右键菜单进入；Desktop 快捷对话由原全局快捷键或独立桌宠唤起。
- 全部保留既有交接：未展开快捷对话时独立桌宠显示，展开后只在快捷对话显示；单位置模式始终只显示所选位置，不因打开快捷对话迁移到其他位置。
- 切换位置只暂停原桌宠窗口的呈现并卸载 DOM，不改任务、草稿、附件、活动素材或用户主动隐藏偏好；恢复时继续使用原窗口几何与缩放。尚未取得设置快照时不先按 all 闪现宠物；写入失败保留原显示值并反馈错误。
- 所有会话/快捷对话宠物只有 running 时自动往返；非运行统一待机，悬停/键盘聚焦优先挥手。独立桌宠同样非运行待机，手动拖动方向动作优先，不受运行门禁限制。
- 宠物跟随当前进入的会话，两处呈现（快捷对话、独立桌宠）共用 SessionPane 已订阅的同一份会话投影；不得从工作区近期任务排序、截断列表或 unreadAt 选择宠物状态。近期任务列表保持原排序与用途。
- 只有当前 sessionId 与快照 sessionId 一致且投影连接为 live 才读取运行事实；无会话、新建草稿、尚未取得匹配快照时待机，断连/重订阅保留的旧快照不能继续驱动奔跑。匹配的 live 快照中，待处理交互优先为待输入，prewarming/running 为运行，completedSuccess 为完成，其余终态/草稿为待机或错误文字；非运行的动画始终待机。该投影不增加订阅、计时器、状态缓存或 Main 业务状态。
- CF Worker 远控页面（如 code.lemon.vin）以既有 RemoteBrowserNavigationScopeContext 为客户端门禁，始终不渲染宠物、市场/快捷对话入口、宠物设置区或占位，不登记原生快捷目标。不得按域名、UA 或 workspace 的 remoteSessionId 判定，Desktop 访问远程工作区仍遵守本机偏好。

| 模式             | 快捷对话 | 独立桌宠（关闭/展开快捷对话） |
| ---------------- | -------- | ----------------------------- |
| all              | 显示     | 显示 / 暂停                   |
| quick            | 显示     | 隐藏 / 隐藏                   |
| desktop          | 隐藏     | 显示 / 显示                   |
| off 或远控客户端 | 隐藏     | 隐藏 / 隐藏                   |

“显示”还需当前存在活动素材、pane 有编辑能力，以及对应平台原生能力可用；用户主动关闭桌宠继续有效。快捷窗口过低时仍沿既有规则收起可选宠物区。

```mermaid
sequenceDiagram
  participant U as 设置 UI / hook
  participant S as 本机 base SettingService
  participant V as QuickConversationSurface
  participant M as 原窗口 owner
  U->>S: update 合法显示位置
  S->>S: 原串行写入 / 校验 / 原子落盘
  S-->>U: 完成后读回快照
  U-->>V: 原设置快照与通知（接收端只读回，不再广播）
  V->>V: 显示位置 + quick open + 远控门禁 → 两处呈现
  V->>M: 仅 show/hide 原桌宠窗口
```

## 验收

- 先补 schema/位置矩阵测试和真实 SettingService 冷读/非法更新原子性测试。
- 原生 E2E 从设置控件切换四种模式，检查两种 quick open 状态的 DOM 和原生窗口实际可见性；关闭不清除 activeId，恢复仍用同一素材，刷新后保持偏好。
- CF 远控上下文在手机/宽屏不显示宠物与快捷入口，原 Composer 仍可发送；桌面 remote workspace 与普通 Web 不被误判为远控。
- 运行、等待、完成、空闲、失败的往返门禁及悬停挥手继续回归；执行 typecheck、lint、架构和目标格式检查。Windows 原生与未实测平台分开报告。
- 当前运行会话即使不在近期列表中，且其他会话待输入、报错或完成未读，仍能在会话/快捷对话奔跑；当前已完成时，其他会话运行也不能带动它。切换会话、进入新草稿和快照尚未切换的间隙不能沿用旧状态。独立桌宠读取同一状态，悬停挥手、拖动方向和原位置显示门禁继续有效。

```mermaid
sequenceDiagram
  participant R as 原会话 Controller / Runtime
  participant P as 当前 SessionPane / 原 session lease
  participant Q as QuickConversationSurface
  participant V as 会话 / 快捷对话 / 独立桌宠
  R-->>P: 同一会话 snapshot / delta（沿原连续流）
  P->>P: 校验当前 sessionId + live 状态，投影宠物状态
  P->>Q: 当前 petStatus（无第二份任务状态）
  Q->>V: 同一状态 + 原显示位置门禁
  Note over P,V: 换会话先拒绝旧快照；恢复沿原订阅，不从任务列表补猜
```

## 实现与验证（2026-10-25）

- Shared 的位置枚举/投影及 AppSettings schema 承担公共合同；新 UI hook 经 useBaseWorkspaceServices/useSettings 读取唯一的本机 SettingService，不新增保存路径。Controller 仍唯一拥有任务状态，Main 仍唯一拥有原生窗口。
- 两项单测通过：五模式矩阵/旧设置默认/非法 patch，以及真实 SettingService 写入、冷读和失败不改磁盘。四项 Windows 原生 E2E 通过：显示位置、独立桌宠状态与手势、市场、原生快捷对话；覆盖零宠物占位、全部模式交接、单位置不迁移、切换保留编辑 DOM、关闭不清除素材及刷新恢复。
- Web/远程目录附件回归 15 项通过，其中 CF 远控上下文在 390/1280px 隐藏入口与宠物、仍能发送，并隐藏宠物设置。桌面远程 workspace 的附件/快捷对话回归保持通过。未在真实 Android/macOS/Linux 设备实测。
- Node 按 mise.toml 使用 24.21.0（通过 Volta 显式选择）。pnpm typecheck、pnpm lint、pnpm architecture:check --changed 通过，架构 baseline 0、新增 0；相关模块均为现有未托管边界，未新增架构依赖。
- 390px 宠物设置截图已检查，无横向溢出，位于 packages/desktop/.e2e-artifacts/pet-display-settings-mobile.png。没有部署线上 CF 前端或替换已安装应用。
- 本次改动共 23 个文件，净增 461 行（含 spec、夹具与测试）；无关的会话内存调查 spec 保持不动。

## 当前会话状态绑定修复（2026-10-26）

- 已确认旧 usePetActivity 读取工作区截断列表的首个优先任务；另一会话等待输入或完成未读，会覆盖当前仍在工作的会话。删除此查询路径，由 SessionPane 从原 lease 的 live 快照一次投影 petStatus，主会话、页内/原生快捷对话和透明桌宠只消费该值。近期任务的原排序与查询保持原用途。
- 补充状态投影单测 2 项与原生回归：当前会话不在近期列表、其他任务等待/错误/完成未读、当前完成但其他任务运行、重订阅暂停、进入草稿和切换会话后重新绑定宠物窗口；悬停挥手、拖动方向、点击和文件投递继续通过。Windows 原生 4 项最终通过，Web/远程目录附件 15 项通过。市场设置标题断言改用语义化 heading，适配当前设置组件的标题层级。
- 按 mise.toml 使用 Node 24.21.0。pnpm typecheck、pnpm lint、pnpm architecture:check --changed 和目标文件格式检查通过，架构 baseline 0、新增 0。修改落在现有 UI、测试夹具与文档边界，未新增状态所有者、模块或跨进程接口。
- 诊断时执行 pnpm knip 未通过，报告既有未使用文件/导出；没有扩展到本次状态绑定之外清理。没有替换已安装客户端、部署 CF 前端或在 macOS/Linux 实测。
- 本次范围共 14 个文件，净增 127 行（含 spec、状态单测与原生/Web 夹具）；无关的本地改动保持不动。

## 移除会话内呈现（2026-11-08）

- 显示位置移除“仅会话”：主会话与新建会话页不再渲染宠物 runway；显示位置只派生快捷对话与独立桌宠两处呈现。后续残留入口清理见下节。
- 全部 = 桌面 + 快捷会话，沿既有交接：快捷对话展开时独立桌宠暂停、关闭后恢复；单位置模式不迁移。旧持久化值 `conversation` 在 shared 设置 schema 边界冷读迁移为 `off`，避免整份设置解析失败回退默认。
- 单测覆盖四位置投影与旧值迁移（shared 矩阵、SettingService 冷读/非法更新）；原生 E2E 调整为四模式矩阵，移除主会话 runway 与占位断言，快捷对话与独立桌宠行为断言保持。

## 清理会话残留入口（2026-11-09）

- 删除整个 `conversation-pet-bar`、隐藏/显示桌面宠物按钮、宠物市场按钮、快捷对话按钮以及空白拖拽唤起区；新建和已有会话均不产生操作栏 DOM 或高度，所有显示位置、桌面/手机宽度、中文/英文和深浅主题一致。
- `QuickConversationSurface` 继续唯一拥有快捷对话 open 与稳定 Composer portal；`DesktopPetSurface` 独立挂载原生窗口 portal，不依赖已删除的操作栏。SettingService、当前会话投影、Main 窗口 owner 和全局快捷键接口不变，不新增状态、命令或持久化迁移。
- 原生登记 ACK → 按位置偏好呈现独立桌宠 → 快捷键/宠物点击或 drop 唤起 → 同一 Composer 移入快捷窗口 → 关闭后放回并恢复允许显示的桌宠，沿上文事件图。主动隐藏仍由原 hook 的局部 dismissed 标记负责，重新挂载或刷新后按原生命周期重新呈现；会话内不再提供恢复按钮。
- E2E 先覆盖新建/已有会话的整栏及三个按钮均不存在、普通输入发送一次且无占位；再验证原生快捷唤起、设置市场、独立桌宠交接与文件投递。CF 远控仍不登记目标或挂载桌宠。

### 验证记录

- 新增回归先在旧实现确认失败（残留 4 个栏/按钮节点），移除整栏后 Web/远端目录附件回归 16 项通过；1280/390px、新建/已有会话、中英文与深浅主题均覆盖，输入上方无占位且每次仅发送一次。
- Windows 原生回归 4 项通过：独立桌宠、四种显示位置、设置市场与原生快捷窗口；覆盖活动宠物下的新建/已有会话无入口、独立窗口交接、同一编辑根与草稿附件、主动隐藏及刷新恢复。首轮市场夹具因遗留 `petDisplaySettings` 参数进入窄栏设置布局，修正切页参数后通过；首轮系统鼠标拖动断言失败，串行复跑通过，未修改产品拖动逻辑或提高超时。未在 macOS/Linux 或真实手机实测。
- 使用 `mise.toml` 指定 Node 24.21.0（Volta 显式选择）。`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过；架构 baseline 0 / new 0，变更仍在现有 ui/web/desktop 模块，未新增依赖或状态所有者。事件顺序沿上文原生登记 ACK 与稳定 portal 交接，Desktop continuous / 手机 replayable 语义未变。
- UI 源码净删除 75 行；其余为验收夹具、回归与规格清理。未替换已安装客户端或部署远控前端。
