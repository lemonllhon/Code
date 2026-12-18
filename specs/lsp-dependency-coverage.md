# LSP 依赖监视的复用边界

补充 [LSP 导航](lsp-navigation.md)。仅在已有授权根内监视；不扩大项目、文件读取或结果范围。不改变协议、桌面连续投递、手机回放或持久化。

```text
查询（单查或批查） → ServerSlot 串行检查连接的依赖覆盖范围
  ├─ 不能覆盖 → 释放旧连接 → 本次冷启动 → 关闭 → 复核目标文件及代次
  └─ 可覆盖 → SlotFileChangeTracker 接收 fs.watch / notifyFilesChanged
                 ├─ 可同步的源码 → flush → 语义查询
                 └─ 需重建的依赖 → 原槽位失效 → 丢弃旧结果、冷启动
```

- 保留现有工作区身份和槽位代次；同一写入的监视回声不重复重启。自通知回声抑制须比对 `notifyFilesChanged` 登记时异步采集的磁盘版本快照（元数据与有界内容摘要）与事件到达时的当前磁盘版本，仅当确认仍为同一版本时抑制回声，绝不仅凭路径与时间窗口吞掉紧随其后的外部保存。监视失败、跨根依赖或无法确认覆盖时不继续复用。不对失效结果做空结果回退，沿用目标复核、取消和有界重试。
- Windows NTFS 默认启用 `LastAccessTime` 自动更新时，语言服务或只读工具读取旧文件/目录可能触发仅变更 `atime` 的 `fs.watch` `change` 事件（`mtime`/`ctime` 均早于监视器挂载基线且元数据未变）。`SlotFileChangeTracker` 在 Windows 上对 `change` 事件执行异步元数据核验并在入槽预备、热同步刷新与结果交付前等待核验落定：确认仅 `atime` 噪声的只读事件予以丢弃，不得误触发 `dependency_watch` 或 `explicit` 失效；`rename` 事件、无法 `stat` 的路径以及 `mtime`/`ctime` 更新或尺寸变化的真实修改继续按原语义生效。LCode 原子写盘产生的临时文件（`<path>.tmp.<pid>.<12-hex>`）不进入目录重命名核验或 Go 嵌入资源失效，避免大仓目录快照截断时每次原子写盘误杀热服务。
- clangd 只在原已验证平台允许复用，必须有工作区监视。工程清单、编译参数或数据库（含 `build/compile_commands.json` 与 `.cache/compile_commands.json`）变化后重建；仅锚定排除工程根内 `<serverRoot>/.cache/clangd/` 后台索引输出，不得误忽略 `.cache/compile_commands.json`、生成头文件或 `.cache/` 子工程。验收：改动 `compile_flags.txt`、`compile_commands.json` 或 `.cache/compile_commands.json` 中的宏定义后，诊断、悬停和跳转使用新的预处理分支。
  - `readSource` 验证的规范工作区根 → `ServerSlot` → `LanguageConnection.start` → `prepare(serverRoot, sourceRoot?)`。clangd 每次启动都由 `resolveClangdCompileCommandsDir` 按发现时的授权边界重新校验数据库；省略第二参数时仍以工程根为界。不缓存链接目标，不把改向后的工作区当成新的授权根，不改变子工程的 cwd、rootUri 或槽位键。
  - 验收：授权 `project` 下，`pkg/.cache/compile_commands.json` 为普通文件或链接至 `project/out/compile_commands.json` 时，均传入 `--compile-commands-dir=<project>/pkg/.cache`，真实 clangd 按数据库宏选择分支。越界、发现后改向根外或无法确认安全的链接不得获此参数；工程根及 `build/` 的有效数据库仍优先。
- 随包 gopls 在已选工程根启动，由本机受支持的 Go 工具链按默认 `go build` 规则选择依赖。单模块按 `go.mod` 的版本及同根 `vendor/`，工作区按最近 `go.work` 及其同根工作区 vendor，不以子模块的 vendor 代替。由 Go 校验 `vendor/modules.txt` 的工作区标记和一致性；不一致时不得悄悄改读 replace。不自行生成或修复 vendor。
  - 复用现有离线子进程环境，不继承进程或用户 Go 配置中的 `GOFLAGS=-mod=mod`，不修改用户配置。以现代 Go（1.16 起默认只读，工作区 vendor 需 1.22+）的只读或 vendor 加载语义为界，不执行依赖修复，不承诺隔离工具链缓存、工作区校验和维护或提供系统沙箱。
  - 验收：临时工程离线执行 `go mod vendor` / `go work vendor` 后，vendor 与本地替换库分别为 int/string 及 string/int，或移走替换库，诊断、悬停均与默认离线构建一致且定义落在 vendor。无 vendor、工作区仅有子模块 vendor、旧模块指令按 Go 默认选择，不得改写模块清单。
- gopls 的 `//go:embed` 匹配不限扩展名（包含 `_*.go`/`.hidden.go`/`testdata/**/*.go` 等非构建 `.go` 文件及非 VCS 目录下的资源）。授权根内潜在嵌入资源的增、删、重命名和不能区分增删的主动通知使槽位失效，保留普通 Go 源码的热同步并在连接重启时重置自身写入回声表；工作区内无 `go.work` 时检查工作区上层是否存在越界 `go.work`，存在或无法排除则保守按单次连接处理。验收：增删已匹配资源（含 `_embed.go`/`.hidden.go`/`testdata/*.go` 等）后诊断准确出现与消失，嵌套 `go.work` 严格选中最近工作区与 `go build` 一致。
  - `SlotFileChangeTracker` 对 `fs.watch` 与 `notifyFilesChanged` 使用同一套结构判定。仅当启动快照精确且包含该普通 `.go` 时才允许热同步；刷新时发现已删除则重建。第 4096 个文件仍精确；超过 4096、目录扫描截断或失败时无法区分新增与修改，收到普通 `.go` 事件即使槽位失效，不将其作为已存在的文件推送。未收到相关事件时仍可复用。
  - 不扩展快照扫描范围。`node_modules`、`.idea`、`.next`、`.turbo` 中的普通 `.go` 既可能是模板，又可能来自 `replace` / `use`。除了增删、重命名及主动通知，外部内容 `change` 也须在通用过滤前使旧槽位失效；同样覆盖这些目录下的 Go 清单和 `vendor/modules.txt` 的内容更新。仍排除 `.git/`、`.lcode/`、根外路径及纯嵌入资源（包括文件名以 `_` 或 `.` 开头的 `.go`）的内容 `change`。验收：`replace => ./node_modules/foo` 在热查询后仅外部改写普通源码，下一次查询的类型、诊断与默认离线构建一致，不依赖主动通知。
  - 验收：在起始 4096、4097 个 `.go` 的临时工程及忽略目录用例中，真实 gopls 对缺失、创建、删除与恢复的诊断应与离线 `go build` 一致；独立验证无文件系统回声的主动通知，精确快照下的已有普通源码编辑保持热同步。
- phpantom 仅按位置/清单识别 Composer 依赖目录（根 `vendor/`、同级含 `composer.json` 的 `vendor/` 或根 `composer.json` 声明的自定义 `config.vendor-dir`），快照跳过以控制体积但监听其 `.php`/`.phtml`/`.stub`/`composer.json`/`installed.json`/`autoload*.php` 与目录替换触发整槽失效（声明越出工作区根的本地 `path` 仓库时保守关闭复用）；普通业务目录（如 `src/vendor/`）完整纳入快照与热同步。验收：修改根 `vendor/` 内依赖类型后下次查询立即反映新类型，修改或重命名 `src/vendor/` 业务文件正常热更新。
- TypeScript、React、Vue 及随包 CSS（承载 Vue 样式反向索引）可能解析 `node_modules` 类型声明或向上解析共享包。上述服务统一启用 `watchNodeModulesTypes`，每次准备复用时检查祖先目录的 `node_modules` 是否可能存在（仅固定名称的元数据，不枚举、不读取包内容、不跟随链接、不在根外挂监视器）；一旦存在或无法排除，按单次连接处理，同一批仍共用一次启动。不得缓存“没有外部包”，以便发现后续安装。验收：只打开子目录，外部类型由 number 改为 string 后三种文件均报告 TS2322，Vue 样式反向索引在 `node_modules` 类型更新后同步刷新类名引用；无外部包且监视可靠时仍可复用。
