# 宠物显示位置

## 规则与所有者

- 设置 → 桌面宠物增加“显示位置”：全部（旧配置默认）、仅会话、仅快捷对话、仅桌面、关闭。保存后立即生效，并沿本机 base SettingService 的 AppSettings 持久化与现有窗口同步路径传播；远程 workspace 不读取或写入远端 Host 的同名偏好。
- 字段为 `desktopPetDisplayMode: all | conversation | quick | desktop | off`，完整设置缺省为 all，patch 只允许合法枚举且不为缺省补默认值。SettingService 继续是唯一写入所有者；不增加 localStorage、宠物库配置或 Main 业务状态。
- 关闭只停止呈现，不删除下载或清除 activeId。主会话与快捷对话不挂载宠物 runway，因此不保留宠物高度；普通快捷对话按钮仍可使用。仅快捷对话/仅桌面同样不在主会话预留宠物区域。
- 全部保留既有交接：未展开快捷对话时主会话和独立桌宠可显示，展开后只在快捷对话显示；单位置模式始终只显示所选位置，不因打开快捷对话迁移到其他位置。
- 切换位置只暂停原桌宠窗口的呈现并卸载 DOM，不改任务、草稿、附件、活动素材或用户主动隐藏偏好；恢复时继续使用原窗口几何与缩放。尚未取得设置快照时不先按 all 闪现宠物；写入失败保留原显示值并反馈错误。
- 所有会话/快捷对话宠物只有 running 时自动往返；非运行统一待机，悬停/键盘聚焦优先挥手。独立桌宠同样非运行待机，手动拖动方向动作优先，不受运行门禁限制。
- CF Worker 远控页面（如 code.lemon.vin）以既有 RemoteBrowserNavigationScopeContext 为客户端门禁，始终不渲染宠物、市场/快捷对话入口、宠物设置区或占位，不登记原生快捷目标。不得按域名、UA 或 workspace 的 remoteSessionId 判定，Desktop 访问远程工作区仍遵守本机偏好。

| 模式             | 主会话（关闭/展开快捷对话） | 快捷对话 | 独立桌宠（关闭/展开快捷对话） |
| ---------------- | --------------------------- | -------- | ----------------------------- |
| all              | 显示 / 隐藏                 | 显示     | 显示 / 暂停                   |
| conversation     | 显示 / 显示                 | 隐藏     | 隐藏 / 隐藏                   |
| quick            | 隐藏 / 隐藏                 | 显示     | 隐藏 / 隐藏                   |
| desktop          | 隐藏 / 隐藏                 | 隐藏     | 显示 / 显示                   |
| off 或远控客户端 | 隐藏 / 隐藏                 | 隐藏     | 隐藏 / 隐藏                   |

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
  V->>V: 显示位置 + quick open + 远控门禁 → 三处呈现
  V->>M: 仅 show/hide 原桌宠窗口
```

## 验收

- 先补 schema/位置矩阵测试和真实 SettingService 冷读/非法更新原子性测试。
- 原生 E2E 从设置控件切换五种模式，检查两种 quick open 状态的 DOM、runway 占位和原生窗口实际可见性；关闭不清除 activeId，恢复仍用同一素材，刷新后保持偏好。
- CF 远控上下文在手机/宽屏不显示宠物与快捷入口，原 Composer 仍可发送；桌面 remote workspace 与普通 Web 不被误判为远控。
- 运行、等待、完成、空闲、失败的往返门禁及悬停挥手继续回归；执行 typecheck、lint、架构和目标格式检查。Windows 原生与未实测平台分开报告。

## 实现与验证（2026-10-25）

- Shared 的位置枚举/投影及 AppSettings schema 承担公共合同；新 UI hook 经 useBaseWorkspaceServices/useSettings 读取唯一的本机 SettingService，不新增保存路径。Controller 仍唯一拥有任务状态，Main 仍唯一拥有原生窗口。
- 两项单测通过：五模式矩阵/旧设置默认/非法 patch，以及真实 SettingService 写入、冷读和失败不改磁盘。四项 Windows 原生 E2E 通过：显示位置、独立桌宠状态与手势、市场、原生快捷对话；覆盖零宠物占位、全部模式交接、单位置不迁移、切换保留编辑 DOM、关闭不清除素材及刷新恢复。
- Web/远程目录附件回归 15 项通过，其中 CF 远控上下文在 390/1280px 隐藏入口与宠物、仍能发送，并隐藏宠物设置。桌面远程 workspace 的附件/快捷对话回归保持通过。未在真实 Android/macOS/Linux 设备实测。
- Node 按 mise.toml 使用 24.21.0（通过 Volta 显式选择）。pnpm typecheck、pnpm lint、pnpm architecture:check --changed 通过，架构 baseline 0、新增 0；相关模块均为现有未托管边界，未新增架构依赖。
- 390px 宠物设置截图已检查，无横向溢出，位于 packages/desktop/.e2e-artifacts/pet-display-settings-mobile.png。没有部署线上 CF 前端或替换已安装应用。
- 本次改动共 23 个文件，净增 461 行（含 spec、夹具与测试）；无关的会话内存调查 spec 保持不动。
