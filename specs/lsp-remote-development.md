# 开发态远端 Agent 的离线语言服务

补充 [LSP P0](lsp-navigation.md)。仅适用于开发态上传本地 `lcode.cjs` 的分支。`packages/server` 的开发态部署负责选包，使用本次连接已探测的 `platformArch`，不以构建机平台或 Agent 运行时版本代替目标和仓库版本。

```text
目标 OS/CPU + 仓库版本 → 开发态部署选定一份资源清单 → 连同 bundle 和官方插件计算 .dev-version
  → 版本和必需文件命中则复用；否则上传同一清单 → 在本次 owner 的解压目录恢复原生入口执行位
  → 替换 packages → 校验 Agent 能力、安装 wrapper → 写版本标记
```

1. 优先使用 `packages/desktop/mock-cdn/releases/<根 package.json 的 version>/glm/<platformArch>/packages/language-servers`。预构建的 `manifest.json` 必须匹配目标且资源完整，不扫描其他版本。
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
