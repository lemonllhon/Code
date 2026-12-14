# LSP 依赖监视的复用边界

补充 [LSP 导航](lsp-navigation.md)。仅在已有授权根内监视；不扩大项目、文件读取或结果范围。不改变协议、桌面连续投递、手机回放或持久化。

```text
查询（单查或批查） → ServerSlot 串行检查连接的依赖覆盖范围
  ├─ 不能覆盖 → 释放旧连接 → 本次冷启动 → 关闭 → 复核目标文件及代次
  └─ 可覆盖 → SlotFileChangeTracker 接收 fs.watch / notifyFilesChanged
                 ├─ 可同步的源码 → flush → 语义查询
                 └─ 需重建的依赖 → 原槽位失效 → 丢弃旧结果、冷启动
```

- 保留现有工作区身份和槽位代次；同一写入的监视回声不重复重启。监视失败、跨根依赖或无法确认覆盖时不继续复用。不对失效结果做空结果回退，沿用目标复核、取消和有界重试。
- clangd 只在原已验证平台允许复用，必须有工作区监视。工程清单、编译参数或数据库（含 `build/compile_commands.json` 与 `.cache/compile_commands.json`）变化后重建；仅锚定排除工程根内 `<serverRoot>/.cache/clangd/` 后台索引输出，不得误忽略 `.cache/compile_commands.json`、生成头文件或 `.cache/` 子工程。验收：改动 `compile_flags.txt`、`compile_commands.json` 或 `.cache/compile_commands.json` 中的宏定义后，诊断、悬停和跳转使用新的预处理分支。
- gopls 的 `//go:embed` 匹配不限扩展名（包含 `_*.go`/`.hidden.go`/`testdata/**/*.go` 等非构建 `.go` 文件及非 VCS 目录下的资源）。授权根内潜在嵌入资源的增、删、重命名和不能区分增删的主动通知使槽位失效，保留普通 Go 源码的热同步并在连接重启时重置自身写入回声表；工作区内无 `go.work` 时检查工作区上层是否存在越界 `go.work`，存在或无法排除则保守按单次连接处理。验收：增删已匹配资源（含 `_embed.go`/`.hidden.go`/`testdata/*.go` 等）后诊断准确出现与消失，嵌套 `go.work` 严格选中最近工作区与 `go build` 一致。
  - `SlotFileChangeTracker` 对 `fs.watch` 与 `notifyFilesChanged` 使用同一套结构判定。仅当启动快照精确且包含该普通 `.go` 时才允许热同步；刷新时发现已删除则重建。第 4096 个文件仍精确；超过 4096、目录扫描截断或失败时无法区分新增与修改，收到普通 `.go` 事件即使槽位失效，不将其作为已存在的文件推送。未收到相关事件时仍可复用。
  - 不扩展快照扫描范围。通用忽略目录内的普通 `.go` 也可能是模板（如 `node_modules/app/a.go`），其增删、重命名及主动通知先于通用忽略规则处理；仍排除 `.git/`、`.lcode/`、根外路径及纯资源内容修改的 `change` 事件。
  - 验收：在起始 4096、4097 个 `.go` 的临时工程及忽略目录用例中，真实 gopls 对缺失、创建、删除与恢复的诊断应与离线 `go build` 一致；独立验证无文件系统回声的主动通知，精确快照下的已有普通源码编辑保持热同步。
- phpantom 仅按位置/清单识别 Composer 依赖目录（根 `vendor/`、同级含 `composer.json` 的 `vendor/` 或根 `composer.json` 声明的自定义 `config.vendor-dir`），快照跳过以控制体积但监听其 `.php`/`.phtml`/`.stub`/`composer.json`/`installed.json`/`autoload*.php` 与目录替换触发整槽失效（声明越出工作区根的本地 `path` 仓库时保守关闭复用）；普通业务目录（如 `src/vendor/`）完整纳入快照与热同步。验收：修改根 `vendor/` 内依赖类型后下次查询立即反映新类型，修改或重命名 `src/vendor/` 业务文件正常热更新。
- TypeScript、React、Vue 可能向上解析共享包。每次准备复用时检查祖先目录的 `node_modules` 是否可能存在（仅固定名称的元数据，不枚举、不读取包内容、不跟随链接、不在根外挂监视器）；一旦存在或无法排除，按单次连接处理，同一批仍共用一次启动。不得缓存“没有外部包”，以便发现后续安装。验收：只打开子目录，外部类型由 number 改为 string 后三种文件均报告 TS2322；无外部包且监视可靠时仍可复用。
