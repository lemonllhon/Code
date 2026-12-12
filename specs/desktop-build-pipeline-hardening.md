# 桌面构建流程与命令边界修复

## 已确认问题

2026-10-30 Windows 打包日志中，`bundle` 先调用 `prepare:runtime-assets`，再调用包含同一步骤的 `build`，Agent 准备分别耗时 198543/196799ms。生产 tsup/Vite 与 electron-builder 两个异步入口直接使用 `spawn + resolveSpawnRuntimeOptions`，在 Windows 重新引入 `shell:true` 参数拼接及 DEP0190。搜索适配器的开发态 `import.meta.url` 分支产生 CJS 警告；Vite 配置使用加载器注入的 `__dirname`，尚不能原生加载。

## 规则、所有者与兼容边界

- `bundle.mjs` 唯一协调本次打包准备：默认准备运行时资源一次，再调用 `build:no-runtime-assets`。单独执行 package 的 `build` 继续自行准备。`skipPrepare` 只读验证已有 mise 后构建，`skipBuild` 不编译；两者都跳过时仍验证已有 mise。任何准备/验证失败立即阻止后续构建。不添加持久缓存、环境开关或“已有文件就跳过”的新鲜度推断。
- `scripts/spawn-command.mjs` 仍是 argv 编码的唯一所有者。生产构建和 electron-builder 异步入口统一使用 `spawnCommand`，保留 cwd/env、stdio、退出码、心跳、既有重试及信号语义；不再把 `resolveSpawnRuntimeOptions` 直接展开到 Node spawn。Windows batch 的参数、中文/空格路径与元字符必须作为数据传递，不能产生额外文件或命令。此范围不声称审计第三方 Shell 程序。
- CLI 的 `search-worker-bundle.mjs` 按模块适配 CJS 定位：`ripgrep-worker` 将 `import.meta.url` 映射到 `__filename`；[LSP 发现模块](lsp-navigation.md#离线语言包与目标端发现)移除开发态路径分支，使用 `__dirname`。生产继续注入随包 Worker，开发态 ESM 定位与原生/WASM 资源预算不变，不全局改写 import.meta 或屏蔽构建警告。
- Vite 配置以自身 `import.meta.dirname` 定位目录，并给配置加载链中的本地 TS 导入使用实际扩展名。默认 bundle loader 与 Node 24 native loader 都能只加载配置；不切换启动入口、不隐藏 native 兼容提醒、不启动 server 或执行生产构建。

```mermaid
sequenceDiagram
    participant B as bundle 协调者
    participant R as runtime 资源准备/验证
    participant P as build:no-runtime-assets
    participant S as spawnCommand
    B->>R: 准备一次或验证已有资源
    R-->>B: 成功；失败则停止
    B->>P: 仅编译（未 skipBuild）
    P->>S: 并行 tsup / Vite argv
    S-->>P: 真实退出结果
    B->>S: electron-builder argv（既有重试策略）
```

## 验收

1. 用注入的命令执行器覆盖四种 skip 组合，展开真实 package script 确认默认只有一次资源准备，验证失败不进入编译。
2. 隔离 Node 报告器及 Windows batch shim 验证实际生产命令执行入口的复杂 argv、退出码和启动失败；安全检查覆盖两个异步入口，不启动 pnpm 构建或 electron-builder。
3. 独立搜索引擎在临时目录完成 CJS 编译和搜索，`empty-import-meta` 为零，其他模块 URL 不被改写；沿用现有资源/忽略规则回归。
4. Vite 只加载配置，bundle/native 两种 loader 均成功，无 native 兼容警告；目录、入口、别名和插件保持相同。
5. 根与 CLI 类型/Lint、格式及架构检查通过；完整安装包及 macOS/Linux 实机构建由后续验收负责，本轮不启动应用、不完整打包、不调用真实 API。

## 2026-10-30 验证记录

- Windows x64 / Node 24.21.0：构建调度、Vite 配置加载、参数编码、发行及 mise 资产回归共 98 项通过；`node scripts/test-workspace-search.mjs` 的 38 项通过。补充 sourcemap 保留后，独立搜索 CJS 的 8 项再次通过。
- 生产构建实际异步入口通过临时 Node 报告器和 Windows batch shim 验证复杂 argv、目录无额外文件、退出码 7 与缺失程序；未执行应用、tsup/Vite 生产构建或 electron-builder。Vite 仅使用 `loadConfigFromFile` 对比 bundle/native 两种 loader，无兼容提醒，输出入口/别名/define/插件一致。
- 根与 CLI 的 `typecheck`、`lint` 通过，CLI 保留既有 2 条 Lint warning 与 Turbo lockfile workspace 提示；修改的 CLI 构建脚本额外 Lint 通过。根格式与修改的 CLI 文件格式检查通过。
- 额外单独对 `vite.config.ts` 执行 TypeScript 检查，仍有 TS7016（`build-metadata.mjs` 缺声明）和 TS2322（覆盖率 instrumenter 的 sourcemap 返回类型过宽）。以提交前源码在同目录临时复查得到完全相同的两项错误；它们是既有问题，本次不将该额外检查记作通过。
- 架构检查 baseline=0、new=0、violations=0。变更属于既有 desktop、lcode-cli 及根构建工具边界，没有迁移运行时业务状态或新增 owner；源代码与测试新增 272 行、删除 39 行，净增 233 行。
- 远端 freshness 检查因 SSH 连接关闭失败。macOS/Linux 原生进程与完整安装包未实测；这些限制不以参数模拟或配置加载代替。
