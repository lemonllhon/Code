# LCode 插件商店（Plugin Store）

插件设置页及其市场浏览/安装体验的领域词汇表。本文件统一定义商店相关术语，供页面、服务和文档使用。

## Language

### 市场与来源

**Official Marketplace（官方市场）**:
唯一官方市场 id 为 `lcode-plugins-official`，目录、缓存与数据均固定在 `plugins/{marketplaces,cache,data}/lcode-plugins-official*`；高级信息展示 Host 实际加载的根路径。当前 `builtin` 目录只展示 LCode 自身随包清单，不再同步任何 ZCode 目录、插件或 CDN 资源；历史 `zcode-plugins-official` 与旧 ZCode CDN 来源已彻底清退并在启动时自动清理。自建市场完成后由用户显式添加独立来源，不预置远程订阅。所有 LCode 内置插件统一以 `@lcode-plugins-official` 身份发布；电脑控制默认启用，显式停用优先。市场是分发归属，不表示作者归属。
_Avoid_: "官方"泛指一切受信市场

**Builtin Plugin（内置插件）**:
随应用包一起分发、启动时播种进官方市场的插件。是官方插件的子集。支持启用/停用，不能卸载或删除；UI 不展示卸载入口，提供启用/停用操作，CLI 也拒绝卸载。内部共用执行宿主不展示为用户插件卡片。
_Avoid_: 预装插件、bundled plugin（口语可用，文档统一"内置"）

**LCode Guide（LCode 使用指南）**:
Lemon `0.1.0` 内置内容插件，身份 `lcode-guide@lcode-plugins-official`，默认启用。
提供 `/guide`、配置导航和 MCP/命令/技能/Hooks/插件诊断技能；不提供执行宿主或工作流
编排。只精确兼容旧 Guide 身份，不从旧市场或缓存发布；动态工作流归 Lemon Workflow。

**Lemon Creators（Lemon 创建器）**:
Plugin Creator 与 Skill Creator 是默认启用的 Lemon `0.1.0` 内置插件，使用
`@lcode-plugins-official` 身份。前者提供插件脚手架、预检和本地 dev catalog，后者
提供技能创建、编辑及试用迭代。草稿/预检、来源添加、安装/更新和真实能力验证是
不同阶段；安装状态仍由现有 CLI inventory/config 管理，创建器不直接改内部缓存。

**CDN Plugin（CDN 插件）**:
市场中通过 CDN 以 sha256 校验的 zip 包分发、按需下载安装的插件。只能来自用户显式配置的有效来源；旧 ZCode CDN 市场已停用，不作为默认目录或安装来源。
_Avoid_: 网络插件、在线插件

**Personal Source（个人来源）**:
用户自行添加的一切插件来源：git/GitHub/URL/本地目录市场、inline 插件。
_Avoid_: 无

**Catalog Auto-Refresh（目录自动刷新）**:
进入商店页时对有效目录的节流后台刷新。当前官方目录为本地 `builtin`，不发起网络刷新；不得借自动刷新恢复旧 ZCode 订阅。
_Avoid_: 与 Manual Refresh 混用；把它称作"检查更新"（更新角标只是刷新的副产物）

**Manual Refresh（手动刷新）**:
商店页顶栏刷新按钮触发的全市场刷新，不受自动刷新节流影响。
_Avoid_: 刷新、检查更新（口语可用，文档统一"手动刷新"）

### 商店页结构

**Public Segment（公开）**:
商店列表页的分段之一，展示且仅展示官方市场的目录（Featured + 分类区块）。
_Avoid_: 官方 tab、商店 tab

**Personal Segment（个人）**:
商店列表页的另一分段，展示全部个人来源的目录，按市场分组。
_Avoid_: 第三方 tab、我的 tab

**Featured（精选）**:
公开分段顶部的策展区，名单来自当前有效目录的 `featured` 字段；`builtin` 只使用随包目录中的名单，不读取旧 CDN 快照。仅存在于公开分段。
_Avoid_: 与 Recommended 混用

**Installed Strip（已安装条）**:
列表页顶部的一排已安装插件图标，点击图标进入详情页。
_Avoid_: 已安装列表（那是 Manage Installed 视图的事）

**Manage Installed View（管理已安装视图）**:
已安装条右侧齿轮进入的管理界面，承载插件级启停开关、更新、卸载、启用状态筛选。
_Avoid_: Installed tab（旧 IA 术语，已废弃）

### 元数据

**Store Listing（商店信息）**:
目录条目携带的展示性元数据：显示名、icon、分类、开发者、网站/隐私政策/服务条款链接、hero 图、示例提示词。描述"如何在商店里呈现"，不影响插件功能。
_Avoid_: 插件元数据（含糊，可能指 manifest）

**Plugin Manifest（插件清单）**:
插件包内 `plugin.json` 的功能性定义（commands/agents/skills/hooks/mcpServers/userConfig…）。描述"插件是什么、做什么"。
_Avoid_: marketplace.json（那是目录，不是清单）

**Example Prompt（示例提示词）**:
Store Listing 提供的可点击提示词，点击后新建会话并预填（不自动发送）。是详情页唯一的"新建会话"入口。
_Avoid_: 快捷指令、prompt 模板、立即试用

### 生命周期状态

**Plugin Lifecycle（插件生命周期）**:
用户从发现插件开始，经过查看、安装、配置、启停、使用、检查更新、升级、持久化恢复，直到卸载或恢复内置插件的完整产品路径。每个阶段都必须同时验证可见 UI 状态和对应的持久化或运行时结果。
_Avoid_: 仅把“安装成功”称为完整生命周期

**Restorable Builtin（可恢复内置插件）**:
旧版本卸载后进入持久化抑制状态的 Builtin Plugin。应用重启不得自动重新播种；它继续出现在 Public Segment，并通过“安装”入口执行干净恢复。新版不再允许内置卸载，不产生新的抑制状态。
_Avoid_: 未安装 CDN 插件、临时禁用的内置插件

**Orphaned Installed Plugin（孤立已安装插件）**:
对应 Personal Source 已被删除、但安装目录和用户数据仍保留的插件。它仍可使用、配置、启停和卸载；来源重新添加前不能更新，重新添加同一来源后恢复目录关联。
_Avoid_: 安装损坏、manifest 缺失、已卸载插件
