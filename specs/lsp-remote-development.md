# 开发态远端 Agent 的离线语言服务

补充 [LSP P0](lsp-navigation.md)。仅适用于开发态上传本地 `lcode.cjs` 的分支。`packages/server` 的开发态部署负责选包，使用本次连接已探测的 `platformArch`，不以构建机平台或 Agent 运行时版本代替目标和仓库版本。

```text
目标 OS/CPU + 仓库版本 → 开发态部署选定一份资源清单 → 连同 bundle 和官方插件计算 .dev-version
  → 版本和必需文件命中则复用；否则上传同一清单 → 在本次 owner 的解压目录恢复原生入口执行位
  → 替换 packages → 校验 Agent 能力、安装 wrapper → 写版本标记
```

1. 优先使用 `packages/desktop/mock-cdn/releases/<根 package.json 的 version>/language-servers/<platformArch>`（兼容回退旧布局 `glm/<platformArch>/packages/language-servers`）。预构建的 `manifest.json` 必须匹配目标且资源完整，不扫描其他版本。
2. 否则使用本地 CLI `dist/packages/language-servers`。仅当清单 `target` 与目标一致时才携带有入口的原生目录及附属文件，缺一个入口不影响其他服务。跨平台或清单无法解析时保留 TypeScript 服务与 SDK、basedpyright、Vue 和原始 `manifest.json`，排除 `phpantom`、`rust-analyzer`、`gopls`、`clangd`。不修改清单冒充目标，不下载。可移植必需文件缺失时中止并指出文件。
3. 只给已选原生程序补执行位，不能依赖 Windows 生成的 tar 文件模式。失败不写成功标记；重试重新选包，沿用原有临时目录隔离和清理。非开发态制品安装、CLI 发现与桌面连续投递、手机重放不变。

验收：同版预构建优先；错误版本、错误目标或残缺预构建不覆盖可用的本地包；跨平台降级不遗留旧原生文件；只改被排除的文件不触发上传，修改被选文件触发上传。临时 HOME 的本地后端只验证打包、解压与部署命令，不证明真实 SSH 或目标二进制运行成功。

## 远端原生 LSP 的列号兼容（不限开发态）

```text
客户端 capabilities([]) → 目标只返回 version:1、extensions、supportsBatch
客户端 capabilities([{negotiate:true}]) → 目标额外返回 supportsExplicitCharacter:true
query / queryBatch → 目标 ProjectNativeServer 校验 → 逐项归一列标志 → 原有 LSP 管理器按目标文件消歧
```

6.4.4/6.4.5 客户端严格校验默认探测响应，不能增加字段。6.4.6 客户端也只发无参探测，未收到扩展能力时省略 `explicitCharacter`，使未传列号与明确的第 1 列在线上都表现为 `position.character: 0`。目标端不按版本或上一次探测猜测意图：仅当有 `symbolName`、零基列为 0 且缺少标志时，按 `explicitCharacter: false` 处理。非零列、无符号名及显式布尔值原样保留，不增加读盘或重试。

验收：查询 `foo.foo` 的 `foo`，缺标志的零列和显式 `false` 都返回 `invalid_position`；批查主项歧义使整批失败，附加项歧义只使该项失败。唯一匹配仍可吸附；显式 `true` 的零列可选中首个，缺标志的零基第 4 列可选中第二个。旧客户端若需在歧义行精确选首个，可改用不带符号名的行列查询。

## 旧目标的源码绑定与旧客户端的符号位置兼容

```text
源端路由 → 通过同一中继探测 → 本次单查或批查采用同一份路由能力
  列标志协商成功 → 目标按 symbolName 和 explicitCharacter 消歧
  未确认 → 同一目标预读一次 → 源端消歧 → 只发已确定的坐标 → 源端逐项核对摘要
目标管理器 → 原生端口校验原始结果 → 按本次请求投影 → 源端严格校验
```

- 源端路由仅在带 `negotiate: true` 的扩展或基础探测成功且响应声明 `supportsExplicitCharacter: true` 时发送列标志。6.4.6 的无参响应即使包含该位，也不能证明 6.4.4 严格中继接受新字段；直连且只能无参探测的目标同样走兼容路径。批查能力仍独立按 `supportsBatch` 判断。
- 未确认整条路由支持列标志时，所有需要光标且带 `symbolName` 的查询都绑定同一文件的有界快照，包括显式非首列。不能在所选根内解析路径时拒绝请求。单查或同文件一批只预读一次，逐项严格消歧后去掉 `symbolName` 和 `explicitCharacter`，防止目标把已选首列当成未传列再次消歧。强制请求 `includeSourceHash: true`，任一成功结果缺少摘要或与快照不符时整次报 `source_changed`，不重试；不得向未请求摘要的调用方泄漏为此额外取得的摘要。无光标操作、无符号名和协商成功的路由不为此预读。
- 验收：当前客户端经 6.4.4 严格中继访问 6.4.6 或当前目标，单查和批查 `foo.foo` 的第 1、5 列均选中对应的 `foo`。未传列（含缺标志的零基第 0 列）仍报 `invalid_position`，主项失败不发查询，附加项失败保留原序。预读后变成 `foo.bar` 时拒绝接受与原快照不符的结果。
- 6.4.4 严格要求每个 location 的 `range`，6.4.5 起允许 `workspaceSymbol` 无位置，但两者请求可能完全相同，`includeSourceHash` 不能证明结果能力。新客户端先探测 `[{ negotiate: true, acceptPositionlessWorkspaceSymbol: true }]`，仅此时新目标额外返回 `supportsPositionlessWorkspaceSymbol: true`。为兼容严格校验请求的中间层和目标，探测被拒时依次回退到原有 `[{ negotiate: true }]`、`[]`，两者响应形状不变；只回退只读探测，不重发查询。
- 仅在协商确认后，源端在包含 `workspaceSymbol` 的 `query` 或 `queryBatch` 顶层发送 `acceptPositionlessWorkspaceSymbol: true`。目标不按 owner 或上次探测记录客户端能力；仅当前请求声明接受时原样返回无位置符号。未声明的调用方（包括可接受但无法区分的旧版本）只收到真实有位置的条目。发生过滤时设 `status: "partial"`、`truncated: true`，累加 `omitted`，合并去重 `scope_filtered`；全部无位置时保留空数组而非假报无匹配。保留已有原因、摘要、批次顺序和各项失败，不伪造坐标；其他操作缺少区间仍拒绝。无新缓存、持久化或投递链路，桌面连续投递和手机重放共用工具结果。
