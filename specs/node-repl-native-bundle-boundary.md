# node_repl 原生依赖打包边界

2026-10-31：用户要求修复完整 CLI 检查中的 Koffi 打包错误，并验证后提交。

原因：node_repl server 引用共享 Node 工具，其中 Windows Job Object 通过动态 import 延迟加载 Koffi。esbuild 仍会追踪此动态 import，继续扫描 Koffi 的跨平台 `.node` 分支，因没有原生模块 loader 而失败。不能用内联二进制或忽略错误替代正常加载。

唯一打包 owner 是 `apps/lcode-cli/packages/node-repl-host/scripts/build.mjs`。构建 server、executor 和 worker 时统一 externalize `koffi`，保留运行时包解析；目标平台原生依赖仍由原 Agent staging 单点携带，不增加另一个复制器或平台判断。

验收：实际构建三个产物；产物保留 Koffi 模块引用，且不内联其他平台 `.node` 路径；在隔离目录用正常 Node 包解析装载产物及 Koffi，并实际调用当前平台的进程 ID FFI；复跑完整 CLI typecheck（含依赖构建）。失败不得写成成功。仅提交此边界修复、对应测试和规格，不混入并行的插件身份/版本改造。

验证结果：`node --test apps/lcode-cli/packages/node-repl-host/scripts/build.test.mjs` 1/1 通过；`pnpm --dir apps/lcode-cli --filter @lcode/node-repl-host build` 通过；完整 CLI typecheck 含依赖构建 27/27 通过。当前机器为 Windows，原生调用已执行；未声称在 macOS/Linux 实机执行。
