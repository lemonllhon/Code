# Computer Use 身份迁移与旧官方源停用

## 范围和产品规则

本轮内置插件与配套 runtime 同步为 `0.1.4`，使用独立的新版本缓存，沿用既有开关及数据身份。
文件系统与 SEA 清单都必须包含 `scripts/browser-tabs.mjs` 与 `scripts/background-elements.mjs`，避免复用缺少原生标签或后台控件操作的旧包。桌面发行仍固定独立 Helper 1.0.12。[后台标签关闭](computer-use-context-guard.md#原生浏览器关闭其他标签)需要带原生复核能力的新 Helper，由观察结果协商，不自动替换发行归档。
Helper 版本独立，需配套支持 Windows 原生标签控件复核的 Helper。见[交互规范第 8 节](./desktop-assistant-v2-fast-copilot.md)。

### 历史记录

2026-10-31 补丁版本发布：Lemon Computer Use 从 `0.1.0` 升级为 `0.1.1`，替代下文
历史记录中的当前版本。内容包 package/manifest、配套 `@lcode/lcode-cua` runtime 与
唯一 builtin definition 同步；filesystem/SEA、Desktop/Remote 分发沿既有清单读取。
实际启用缓存为 `plugins/cache/lcode-plugins-official/computer-use/0.1.1`，身份仍为
`computer-use@lcode-plugins-official`，默认开启与显式关闭、options、scope、data 的
原有选择保持。版本号不参与数据身份，不改写其他插件版本或已有 14 方法 wire contract。
该补丁包含 `computer-use-reliability.md` 已实现修复，不把版本升级描述为 macOS 真机
验收完成；Desktop Helper 的安装 build identity 仍沿原桌面发行链独立维护。

验收：现有版本/seed/SEA/UI/缓存及生命周期测试核对新版本，保留旧版迁移夹具；本机
通过原插件 owner 生成和读取新缓存，核对启停/数据目录稳定；构建与类型/lint/架构检查。

发布验证：相关回归 36/36（含 Desktop/手机版本展示、SEA、旧版缓存迁移、生命周期、
真实共享 staging 与 worker 同步）。当前 CLI 已构建，隔离资料根的实际 `plugins list`
返回 Lemon Computer Use `0.1.1`、enabled true；本机缓存也为 `0.1.1`，配置文件字节
原样保留，data 继续复用既有兼容身份目录。根/完整 CLI typecheck、lint 均 exit 0，
CLI 仍有既有 optional chaining/spread 警告与 Turbo lockfile 提示；架构 0 violations /
0 baseline / 0 new。涉及既有 lcode-cli 与独立 lcode-cua 包，不新增状态 owner；本次
版本升级 10 个文件净增 32 行（不计前序功能及生成产物）。安装版 Desktop 与
常驻 Helper 未替换或重启；源码和缓存升级不等于运行中版本已切换。

2026-10-31 缓存路径修订：当前官方插件缓存使用 `plugins/cache/lcode-plugins-official`，
替代下文历史缓存路径保留规则；身份/data 兼容键继续保留。启动在新 seed 完整验证后
移除旧缓存命名空间中的同一发布物，不从旧 ZCode 缓存复制发布内容；详见
`builtin-plugin-lifecycle.md`。内置插件不得卸载，只允许停用；旧 suppression 兼容读取。

2026-10-31 默认启用修订：Lemon `computer-use/0.1.0` 缺省启用，CLI definition、共享
Settings 默认集合与独立 Helper broker 的缺省判断保持一致。User/Workspace 的显式
`false`、插件系统关闭、suppression、Helper 产品 gate 与 owner/lease 授权边界继续优先。
输入框入口缺省显示（`computerUseComposerEntryHidden=false`），已持久化的显式隐藏或
关闭选择不因默认值变化被覆盖；UI 未加载设置时采用同一缺省。Host/Helper 仍通过现有
路径按需装配，不新增进程所有者、权限旁路或运行中会话的自动重建。

验收覆盖空配置默认启用、旧/新键显式关闭、Workspace 覆盖、插件系统关闭、suppression、
产品 gate、第三方同名不能覆盖官方关闭，以及设置 schema 与 UI 缺省显示一致。

用户确认仅电脑控制改名，现有市场 ID 保留；随后要求移除旧官方市场源，但保留插件，待自建市场完成后再接入。

- 新电脑控制身份为 `computer-use@lcode-plugins-official`。
- `computer-use@zcode-plugins-official`、`zcode-cua@zcode-plugins-official` 是精确兼容别名。
  不接受其他市场中的同名插件作为官方电脑控制，也不通过修改 label 推断权限。
- 旧市场 `zcode-plugins-official` 保留为历史分发归属；Computer Use、Browser Use 和共用
  node-repl-host 使用 `@lcode-plugins-official` canonical 身份，不能从身份反推或新增网络市场。
- shared 的纯函数统一规范化身份、配置键和存储键；CLI 插件注册表是启用状态和能力的权威。
  metadata/catalog/新生成引用使用新 ID，历史引用在严格格式校验后规范化。
- User/Workspace 各自规范化后再按已有优先级合并。显式新键优先，其次当前旧键，再其次最早旧键；
  `false` 不丢失。suppression 取别名并集；配置写入清除别名，保留其他字段及敏感配置。
- LCode 的显式安装身份与插件数据目录兼容原存储归属，缓存使用新物理命名空间；旧 ZCode seed 与
  市场快照按下述品牌隔离规则处理。管理操作将新身份解析到已有来源，不更改账号、鉴权、
  会话 owner 或工具命名空间。
- Broker 独立 JS 运行时仅接受同一组精确别名，机械测试与 shared 常量保持一致。

## 旧源停用

### 2026-10-31：品牌间插件隔离（替代历史缓存与 CDN 快照保留规则）

- LCode 仅使用自身随包发布的插件和用户在 LCode 中显式添加的来源。接入自建市场前，
  内置目录只有本地 `builtin`，不得订阅、展示或安装旧 ZCode 市场的 CDN 条目。
- 旧 CDN 的 `/zcode/official-plugin/marketplace.json` 与
  `/lcode/official-plugin/marketplace.json` 均为停用地址；配置声明、known records、
  懒加载、添加与刷新必须一致拒绝，不能依赖 URL 中的品牌替换碰巧命中。
- `builtin` 的官方目录只读取当前 bundled 分片。旧 CDN 快照不再参与合并；未来显式配置
  的独立自建市场仍按自己的来源与身份加载，不借旧官方缓存获得授权。
- CLI plugin adapter 唯一拥有插件缓存清理与发现。带 `.zcode-plugin-seed.json` 的旧官方
  seed 是 ZCode 遗留资产，移出 LCode 的可搜索缓存；不删除 `.lcode-plugin-seed.json`
  标识的当前随包资产或用户手动安装的第三方插件。Computer Use 保留 Lemon 发布的
  `0.1.0`，缺少当前 bundled 清单时不得通过遍历缓存挑选旧的同名官方插件。
- 版本选择只由当前 bundled 清单决定；普通文件搜索不能成为插件能力注册或启用的来源。
  Computer Use 未启用时继续报告不可用，不自行选择旧 SDK 或绕过 broker 权限。
- 已迁入本机的旧 Computer Use 缓存、旧 CDN 快照与继承来源本次同步清理；不修改旧
  ZCode 应用自身的进程、会话、凭据或独立数据根。

```mermaid
sequenceDiagram
  participant Boot as LCode 启动
  participant Inventory as CLI 插件 adapter（唯一 inventory owner）
  participant Bundle as 当前随包资产
  participant Session as 会话能力目录
  Boot->>Inventory: 初始化 LCode 插件存储
  Inventory->>Inventory: 清理有旧 ZCode seed 标记的缓存；停用两种旧 URL
  Bundle->>Inventory: seed 当前插件与本地 bundled 目录
  Inventory->>Session: 按启用状态投影当前插件的技能/能力
```

验收：LCode 启动使用独立的插件配置与存储；清理幂等且保留 Lemon `0.1.0` 与第三方安装；无 bundled 清单时
不发现缓存插件；两种旧地址的显式添加与全量刷新零网络；builtin 的商店没有旧 CDN 条目；
显式自建来源正常；当前 Computer Use 的技能路径仍指向 `0.1.0`。

- 删除旧 CDN manifest 默认源；既有该官方源记录迁移为本地 `builtin` 来源。
  当前 bundled 目录与 LCode 用户配置保留；旧 ZCode CDN 快照不再使用。
- `builtin` 表达无网络源的本地目录；自动刷新不触发，手动刷新为读取 bundled 的本地操作。
  不伪造新 URL，也不自动切换到未来尚不存在的市场。
- 旧官方 manifest URL 不再被旧配置、刷新、安装前懒加载或显式添加重新激活。
  其他用户手动添加的来源保持原行为。现有插件可离线使用、启停、配置、卸载和恢复内置插件。
- 新的远程市场源需要日后显式配置及单独的来源迁移校验。

```mermaid
flowchart LR
  A[旧/新插件 ID 或历史引用] --> B[shared 精确身份规范化]
  B --> C[CLI 插件注册表与各 scope 配置]
  C --> D[会话冻结能力 catalog]
  C --> E[原市场/缓存/数据存储键]
  D --> F[原 Broker capability + generation]
  G[旧官方 URL 记录] --> H[Host 本地 builtin 来源]
  H --> I[保留 bundled/CDN 目录与已安装插件]
```

## 验收

测试规范化幂等、旧/新键冲突、显式关闭、Workspace 覆盖、suppression、配置保存/重置、
新旧引用去重/恢复、第三方同名隔离、Node Repl 能力与 Broker authority 注入、
内置卸载恢复、推荐引用解析、数据目录复用、离线源迁移及重复刷新零网络。
Mac Helper 修复和 Windows 现有链路独立回归；不以品牌改名代替平台修复。

共享导出是 OAuth 内嵌 worker 的构建依赖；同步运行仓库生成器和 notice 生成器，
并使用 `scripts/desktop-agent-sync.test.mjs` 验证生成物与当前依赖一致，不手改鉴权实现。

## 验证记录（2026-10-23）

- Computer Use runtime 全量 190 项、插件迁移/配置/管理相关 30 项、Renderer 6 项通过。
- 发布回归首轮 168 项通过、1 项跳过，唯一失败为内嵌 worker 过期；重新生成后对应同步门禁 7 项全部通过。
- 额外鉴权 owner、刷新和取消回归 8 项通过。
- 根目录与 CLI 的 typecheck/lint 通过，架构检查无新增或基线违规。
  CLI 仍报告原有 `tool/registry.ts` lint warning 及 Turbo workspace lockfile 提示。
- 使用仓库生成器更新 worker 与 inventory 的对应摘要；未打安装包，用户自行重新构建后验证完整产品链路。

## 验证与清理记录（2026-10-31）

- 涉及 shared、CLI 插件 adapter/bootstrap 与 provider-node 生成物；实现及回归测试新增
  492 行、删除 51 行、净增 441 行（不含规格、词汇表与内嵌生成物）。inventory 的唯一
  owner 仍是 CLI adapter；启动按上图先清理再 seed，未改变会话/远程链路所有权。
- 使用 `mise.toml` 指定的 Node 24.21.0。插件隔离、身份与来源退役相关测试通过。
- 根目录与 CLI 的 lint 返回 0；CLI 仍有本次未修改的 privacy-model、background-compact
  与 tool registry 三处 warning。架构检查 violations / baseline / new 均为 0，修改文件格式通过。
- 根 `pnpm typecheck` 最后一次失败于 model-provider-section 的 Detail / ProviderPolicyPanel；
  CLI 类型检查失败于本次未修改的 privacy-model.test 与 compact-active-commit，单独检查
  bootstrap 还报告现有隐私配置接口不一致。未改动或回退这些并行中的本地工作。
- 扩大 Computer Use 内置插件回归时，5 个 staging 夹具因缺少当前 build provenance 失败；
  对应 fixture 和 staging 实现均未被本次修改，未将这组检查记为通过。
- 按仓库生成器重建内嵌 worker 并运行 notices；`scripts/desktop-agent-sync.test.mjs` 7 项通过。
- 本机已清除 19 个带旧 seed 标记的缓存版本和旧 CDN 快照，移除继承的外部市场记录与其
  缓存。当前 Computer Use 可搜索版本只有 Lemon `0.1.0`，其 manifest / skill / SDK 摘要
  在清理前后相同；其他当前随包组件保留。本次未替换已安装应用，代码规则随新构建生效。
