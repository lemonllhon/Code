# 离线语言服务接入记录

本轮从 L-GO `dd1b1b41` 开始，freshness 通过，Node 24.21.0、pnpm 10.34.6。保留既有 Worker 和 inventory 改动。仅接入外部语言服务器，Magpie、plugins、OAuth、UI 及共享传输协议均不在本轮拉取或更改范围。

候选与实施边界见 [LSP 规格](lsp-navigation.md)。TS SDK 6.0.3、typescript-language-server 5.3.0 与 basedpyright 1.40.2 保持不变。四个原生服务从构建期解析，Vue 适配收敛在 LSP adapter；Java 与 C# 不默认重分发。按平台分别记录来源、验证和未覆盖项。

## 采用点与验收

| 候选                 | 采用点与交付                                                                                                             | 验收                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| PHP、Rust、Go、C/C++ | [原生来源、摘要、运行条件](lsp-native-assets.md)：PHPantom 1.1.0、rust-analyzer 2026-12-07、gopls v0.25.0、clangd 23.1.0 | Windows x64 真实定义、引用、实现、调用点悬停和未打开依赖的位置、类型修改及还原。clangd 使用编译数据库，索引并行度 2。PHP 方法声明处可能无悬停。 |
| Vue                  | [Volar 2.4.33 与 Vue 插件 3.4.1](lsp-vue.md)，在同一进程内调用 TS Session                                                | 模板追踪、引用、组合函数、实现、类型与依赖变更；拒绝项目插件与任意命令。                                                                        |
| Java、C#             | [JDT LS 1.58.0 与 csharp-ls 0.28.0](lsp-optional-packs.md)，按目标用户独立发现                                           | JDK 21/25、.NET 10 SDK 真实查询及取消回收。仅源码级导航，不执行项目构建和还原。                                                                 |

标准 CLI、桌面和生产远端以目标清单及入口摘要校验；[开发态部署](lsp-remote-development.md)不携带错误架构。Windows 构建机实测六个 OS/CPU 目标的七服务目录，检查每个目标的四个原生程序与头文件、许可材料和清单。新增五服务及清单合计 202,825,264 字节，按 tar.gz 级别 9 打包为 70,975,314 字节；未测最终安装包增量。

首次 Rust 真实测试前后发现 rustup 新增 `rust-src`。固定上游的 `crates/project-model/src/sysroot.rs` 在默认发现缺源码时执行组件安装，单独设置 Cargo 离线参数无效。已改为禁用工具链自动安装、默认关闭标准库加载；用不带 rustup 和源码的独立编译器以及显式 `RUST_SRC_PATH` 两种环境分别通过五项验证。保持现有用户组件不回滚。

## 可复验入口与边界

```sh
pnpm --dir apps/lcode-cli --filter @lcode/adapters build
pnpm --dir apps/lcode-cli --filter @lcode/cli build:desktop-agent
node --import tsx apps/lcode-cli/packages/adapters/src/lsp/real-native.integration.ts
node --test apps/lcode-cli/packages/cli/scripts/lsp-bundle.test.mjs
node --import tsx --test scripts/language-server-assets.test.mjs
```

给真实原生回归追加 `--probe-reuse` 可强制复用作为对照，不用于正式运行。Windows x64 上 PHPantom 在接口返回类型变为 `float` 后仍给出 `int`，gopls 在定义移到第 3 行后仍返回第 2 行；两者在正式策略中逐次释放。rust-analyzer、clangd 各连续六轮通过位置、类型更新和还原，允许在该目标上复用，空闲两分钟释放。其他新增组合逐次释放。

验证针对小型项目，不代表大型项目索引时间或内存上界。其余五平台验证构建及文件架构，未实机运行；未验证真实 SSH、系统级断网、签名与安装程序。后续验证项：跨平台实机、重型项目索引和长期驻留一致性。没有推送或发布。
