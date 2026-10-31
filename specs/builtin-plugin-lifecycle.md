# 内置插件使用与管理

## 规则与所有者

- 当前 LCode 随包目录中的插件属于 Builtin。CLI adapter/bundled catalog 是来源权威，
  不按名称、作者、UI 标签或缓存路径片段推断第三方插件的删除权限。
- 内置插件只允许启用/停用，不允许卸载或删除。界面所有卸载入口完全隐藏，显示启用/停用；
  后端卸载命令再次校验当前 bundled 身份，返回 `BUILTIN_PLUGIN_UNINSTALL_FORBIDDEN`，
  不删除 cache/data、配置、开关或安装记录。个人来源插件保持既有卸载语义。
- 共用 node-repl-host 是内部基础设施，不展示用户安装/卸载卡片。Browser Use、Computer
  Use 与其他可见内置插件的启停仍由现有 CLI 配置 owner 和 service/store 单路径执行。
- 旧版本留下的 suppression/restorable 数据继续可读，可由原恢复接口处理；本轮不自动
  重新开启用户明确关闭或已移除的功能。未来 UI 不再产生新的内置卸载状态。
- “立即试用”改为“立即使用”（英文 Use now）。沿用标准新建会话并预填插件引用/提示词
  的使用入口，不改变自动发送、权限、账号、平台能力或窗口/会话所有权。

## 高级信息的根路径

- 两个详情入口均展示当前 Host 的 CLI `PluginMetadata.rootPath`，经现有服务 DTO 投影；
  不根据 UI 名称、canonical ID、作者或本机工作区拼接/改写路径。远程插件展示远端 Host
  路径，不能误报浏览器客户端或本地桌面路径。
- Lemon Browser Use、Computer Use、node-repl-host 均以当前 `0.1.0` 发布，根路径应落到
  各自实际当前 seed 目录；manifest 版本、维护者、SDK/执行器和 seed 来源可实际核对。
- 当前缓存根必须为 `plugins/cache/lcode-plugins-official`，高级信息展示对应真实物理路径；
  `zcode-plugins-official` 只可保留为历史身份/data 兼容键，不能继续作为当前缓存根。
  不能仅改显示文本掩盖实际加载旧缓存。品牌迁移排除旧 inventory 的规则继续有效。
- 启动先从当前仓库 seed 并校验新根、manifest、marker 与必需 SDK/执行器，再清理旧命名
  空间中有 seed 来源证据的同一内置插件版本，并更新指向旧缓存的安装记录。失败保留旧
  文件且不把未验证新根当作可用；插件 data 与显式开关不迁移、不删除。清理幂等。

```mermaid
sequenceDiagram
  participant UI as 插件卡片/详情/管理页
  participant S as 现有 PluginManagement service
  participant C as CLI 配置与 bundled inventory owner
  UI->>C: 经 service 读取真实插件来源和 rootPath
  C-->>UI: 当前版本、根路径与启用状态
  UI->>S: 启用/停用
  S->>C: 更新现有 scope 配置并刷新投影
  UI->>S: 旧客户端尝试卸载内置插件
  S->>C: uninstall command
  C-->>UI: 拒绝，不删除任何状态或文件
```

## 验收

- 内置插件卡片/详情及已安装管理页均没有卸载项；启用时显示停用，停用后显示启用；程序化旧客户端卸载
  被拒绝且 cache、data、config 未变。第三方同名插件仍可卸载。
- 真正点击“立即使用”继续调用原使用入口；中英文文案一致，既有选择/预填流程可用。
- 浏览器 E2E 展开“高级信息”，确认真实 Host rootPath；根路径中的 manifest 与当前插件
  身份/版本一致。旧缓存不参与新发布选择；历史存储目录名称不被伪装成另一条路径。
- 执行相关回归、根/CLI typecheck 与 lint、架构检查，分别记录已有失败。

## 2026-10-31：商店启停入口补齐

独立 PluginStorePage 遗漏 onSetEnabled，菜单因而不显示停用；同时旧规则保留了置灰的
卸载项。本次补齐该页面的 User scope 启停，复用现有 store/service/CLI 写入与 pending、
失败回滚；成功后沿原能力变更刷新路径失效草稿并刷新技能，失败不执行成功收尾。
Computer Use 忙碌保护和 workspace identity 继续生效，不新增配置或状态 owner。
共用菜单及管理列表按同一来源策略隐藏内置卸载，管理列表也提供可见的启停菜单项；
个人插件卸载保持可用，后端内置卸载拒绝仍保留。验收实际商店页面 390/1280 宽度的
停用/启用往返、pending 防重复、失败回滚和详情入口，以及内置无卸载、第三方可卸载。

本轮验证：两项浏览器 E2E 在 390/1280 宽度覆盖商店、详情与已安装列表；根 typecheck、
lint 与架构检查通过（violations/baseline/new 均为 0）。变更仅涉及 UI 展示与原启停回调
接线、对应测试和规则文档，未修改 CLI 配置 owner 或升级逻辑。
本轮 UI 三文件净增 55 行；两份 E2E 测试净增 175 行（其中新增测试文件 171 行），
文档变更另计，不包含其他并行任务的工作区改动。

## 2026-10-31 实施与验证记录

- 状态所有者保持 CLI plugin inventory/config；UI 共用纯函数投影并发送原有命令。
  缓存迁移在 storage lock 内完成：当前源码 seed → 校验新根/必需文件 → 原子更新安装
  路径 → 删除有来源证明的旧版本 → 清空旧命名空间。重复运行幂等，不改变 data 和显式停用。
- 本机已从当前源码生成四个 Lemon `0.1.0` 发布物：Browser Use、Computer Use、
  node-repl-host、Lemon Workflow。新物理缓存仅使用 `lcode-plugins-official`，旧命名
  空间中的四个剩余版本已清理；Computer Use 的 User 开关已启用。
- 90 项功能回归、3 项真实浏览器/MCP/UI E2E、7 项 Agent/生成文件同步回归全部通过。
  E2E 覆盖 390/1280 宽度、内置卸载禁用、第三方卸载、停用、立即使用、高级信息真实路径，
  以及当前 SDK/共用宿主的导航、输入、点击、截图与 fresh kernel。
- 根目录与 CLI 的 typecheck、lint 均退出 0；CLI 保留既有压缩逻辑/集成测试警告，
  嵌套 pnpm 仍报告本机另一 Node 版本及 lockfile workspace 提示，不将其写成无警告。
  架构检查 violations/baseline/new 均为 0；OAuth worker 与许可证 inventory 已重新生成。
- 涉及 Shared、CLI、UI、Server 与 Desktop 的现有模块，未增加状态所有者。缓存、清单、
  启动与可见性这组 11 个已跟踪文件为 +178/-68，两份新 adapter 共 270 行，净增 380 行；
  此统计不含其他身份、SDK、测试、spec 变更，也不计入工作区其他并行任务。
- 当前安装版 Electron 二进制未替换、未重启；持续采用新缓存规则和新 UI 需要由本源码
  构建更新安装版。源码修复与本机缓存清理不等于旧运行进程已热更新。
