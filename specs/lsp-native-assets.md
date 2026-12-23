# 离线语言包的原生构建输入

遵循 [LSP 导航 P0–P5](lsp-navigation.md)。`scripts/native-lsp/index.mjs` 是四个原生目录的唯一构建写入者。上层构建器按目标独占绝对输出目录 `packages/language-servers`，调用 `await stageNativeServers(root, target)`，接受成功返回的 `{id, version, source, license, sha256}[]` 后才可发布。`sha256` 是落盘入口的 SHA-256，不是压缩包摘要。`nativeRequiredFiles(target)` 同步返回相对 root 的正斜线文件路径。仅支持 `win32/darwin/linux` 与 `x64/arm64` 六种组合，不从宿主推断目标，不修改 SDK、其他服务、清单和运行期发现逻辑。

```text
调用方指定目标 → 校验归档缓存或 Go 模块 → 独立临时目录解包或交叉编译
  → 从仓库读取并校验固定许可原文，按各服务要求写入临时目录（gopls 从模块提取）
  → 校验目标架构、许可、头文件及执行位 → 替换四个服务目录 → 返回入口摘要
```

下载缓存按内容 SHA-256 复用，每次重验，完整下载且校验通过才可入缓存。目标错误、摘要不符、缺失资源、编译或发布错误均中止，不回退到宿主 PATH 上的服务器。调用方丢弃失败轮次的输出，同一目标可重跑；不支持并发写同一 root。此流程仅在构建机运行，不引入桌面或手机会话状态、运行期下载或远端二次编译。

## 构建输入和验收

- PHPantom 1.1.0 和 rust-analyzer 2026-12-07 使用各自 GitHub Release 的平台归档及同标签许可；目标入口分别为 `phpantom/phpantom_lsp` 和 `rust-analyzer/rust-analyzer`。Windows 所有入口加 `.exe`。
- gopls v0.25.0 校验 Go 官方模块与 go.mod 的 h1，按目标 `GOOS/GOARCH`、`CGO_ENABLED=0` 构建 `gopls/gopls`，保留许可。CI 使用 Go 1.27（本机基线 1.27.4），依赖走 Go 模块缓存和校验数据库。
- clangd 23.1.0 使用 clangd 官方 x64 与 macOS 通用 ZIP，Windows、Linux Arm64 使用同版本 LLVM 官方 tar.xz。保留 `clangd/bin/clangd`、完整 `clangd/lib/clang/23/include` 树和许可。仅在构建时需要 Node 24.21、tar（Arm64 需支持 xz）及 Linux 的 unzip，Windows 使用系统 bsdtar。
- PHPantom、rust-analyzer、clangd 的五份许可原文按 SHA-256 共享 `third-party/upstream/<摘要>.txt`，登记为发行输入。`scripts/native-lsp/sources.mjs` 维护同标签来源、摘要和目标文件名。六个目标均直接校验并写入同一份原始字节，在线和离线构建都不读取许可缓存或请求 GitHub Raw。即使 Raw 返回 429，归档与 Go 依赖齐备时仍应完成制备。仓库原文缺失或摘要不符则报错，保留已有服务目录。
- `LCODE_NATIVE_LSP_CACHE` 可指定绝对构建缓存目录，默认 `~/.cache/lcode/native-lsp`。离线构建先在联网机按相同目标预热并转移归档及 Go 模块缓存（含 `go/mod`），再设 `LCODE_NATIVE_LSP_OFFLINE=1`。缺失归档按报错中的固定 URL 补交至 `<缓存目录>/<SHA-256>` 后重跑。版本更新须核对官方 Release API 中各归档 `digest`、同标签许可和 Go 校验库，同步更新许可原文、锁定值与发行清单并复验六目标。缓存和二进制不进库。
- 默认测试检查六目标必需文件和锁定输入、无效目标、缓存校验失败。`LCODE_NATIVE_LSP_TEST_TARGET=<target>` 另测真实构建、内容摘要、许可、完整头文件、无关目录保留、可执行位及本机版本命令。资产验证、实际目标端 LSP 查询和最终安装包体积分别记录；交叉构建不会运行外平台文件。

## 目标条件与实测边界

- Windows 两种架构的 PHPantom 官方 PE 导入 `VCRUNTIME140.dll`，需目标架构的 Microsoft Visual C++ v14 运行库。Linux 的 rust-analyzer 依赖 glibc 2.28，Linux Arm64 的 LLVM clangd 依赖 glibc 2.34、libstdc++（GLIBCXX_3.4.30）与 libz。构建不复制宿主系统库，不运行安装器。
- Arm64 构建期 LLVM 归档较大，Windows 763,493,044 字节、Linux 1,828,948,604 字节，归档不随包。macOS 使用官方通用二进制。Windows 文件系统不能记录 POSIX 执行位；从 Windows 制作 Unix 归档时，归档器必须显式标记这四个入口为 `0755`。
- Windows x64 构建机实测：六目标均完成入包和架构检查，只有 Windows x64 实际运行四个版本命令。四目录合计 201,468,354 字节，系统 bsdtar 的 ZIP 为 68,993,841 字节，不代表桌面安装包增量。rust-analyzer 发布标签 2026-12-07 的程序自报 `0.3.3146-standalone (ab4c80c6aa 2026-12-05)`，按同标签提交号核对。
