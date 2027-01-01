# Computer Use Helper 独立分支解耦与六平台线上统一发行

## L-GO 接入 Helper 1.0.13

- 桌面构建在 `packages/desktop/resources/cua-helper-release.json` 固定 1.0.13，由 [cua-helper-v1.0.13](https://github.com/lemonllhon/Code/tree/cua-helper-v1.0.13) 触发六平台独立发行。正式导入核对远端标签、发行收据和归档摘要。
- 1.0.13 配合内置插件 0.1.4 支持 [Windows 浏览器后台关闭其他标签](computer-use-context-guard.md#原生浏览器关闭其他标签)。小窗最低兼容版本保持 1.0.10。
- 验收覆盖 Helper 版本握手、六平台收据和后台原生标签按压。即使归档摘要正确，打包也拒绝清单版本为 1.0.12 的旧包。

## 上一版 Helper 1.0.12

- 标签 [cua-helper-v1.0.12](https://github.com/lemonllhon/Code/tree/cua-helper-v1.0.12) 对应提交 `b4b8b873b`，增加 [后台控件派发前校验](computer-use-context-guard.md#跨平台后台控件操作)。

## 上一版 Helper 1.0.11

- 标签 [cua-helper-v1.0.11](https://github.com/lemonllhon/Code/tree/cua-helper-v1.0.11) 对应提交 `2f4fdb40f`，增加输入中断清理及 Windows 原生浏览器标签关闭按钮复核。

## 2026-12-30 桌面接入 Helper 1.0.10

- 上一版桌面构建使用标签 `cua-helper-v1.0.10` 的[六平台发行包与收据](https://github.com/lemonllhon/Code/releases/tag/cua-helper-v1.0.10)。标签指向 `09ee67d6`。版本仍由 `packages/desktop/resources/cua-helper-release.json` 唯一指定，沿用标签、发行收据、归档摘要和嵌入后完整性校验。
- 隔离的桌面桥接验收同时核对 `pointerContext` 和 `deviceLease`，并保留 1.0.9 已有能力的检查。客户端按已认证的能力协商处理，系统权限或指针归属无法验证时保留原拒绝语义。

## 2026-12-30 桌面接入 Helper 1.0.9

- [六平台发行包与收据](https://github.com/lemonllhon/Code/releases/tag/cua-helper-v1.0.9) 已发布，标签指向 `ca668d2c`。桌面构建只在 `packages/desktop/resources/cua-helper-release.json` 固定版本。源码标识和每个包的摘要继续由发行收据提供。
- 打包验收要识别并拒绝残留的 1.0.8 进程。真实归档的桌面桥接测试还应核对 `safeInput`、`turnTakeover` 和 `pasteTarget`。运行时按已鉴权的能力声明分别启用，版本号不代表权限已授予。
- Helper 发布使用轻量标签。当前两端注册表通过 GitHub 的 `commits/tags/<tag>` 核对提交，已确认此路径对本仓库的附注标签返回 422。
- 即便旧归档的摘要有效，打包也必须拒绝与固定版本不一致的清单。打包自检还要对照实际启动的进程 PID 和 `broker_info.helperVersion`，在版本缺失或不一致时停止验收。仅在验收时强制核对，保留旧版客户端与 Helper 的运行时兼容。

## 2026-12-29 补充约束与验收

- 已打包的正式版和 Preview 只加载随包 Helper。Desktop Main 在构造 Host 环境时移除继承的开发根目录和未签名开关，兼顾 Windows 环境变量大小写。未打包调试保留显式开发根目录。
- 导入时唯一登记每个资源目录对应的原始摘要。签名后即刻检测保持不变，最终在构建器的 afterAllArtifactBuild 对已登记的所有 Helper 再检查一次。Linux 以及缺少签名凭据的构建不能依赖 afterSign 触发。无登记、目录缺失、摘要变化都中止构建。
- 打包自检按构建脚本的产品身份定位产物。缺省或未知 `LCODE_ENV` 使用 Preview，生产后端配显式预览身份也使用 Preview，避免混入旧正式包。
- 正式发行的六个目标在打包后、暂存前以隔离的临时会话运行桌面产物的 CLI、官方 node_repl 和真实 Helper。默认核对 Helper 进程与版本，并调用本测试会话停止指令进行有鉴权的往返，不枚举用户桌面、不发送键鼠、不请求授权。Linux 使用独立 X11 和会话总线。授权齐备的隔离桌面可显式启用交互验收，在自建窗口按 PID、窗口编号及随机标题校验目标、读取控件和截图、输入中文并回读。禁止按名称绑定已有应用或采集用户屏幕内容。测试结束等待测试进程退出，删除本次临时目录。单独报告无输入连通结果及真实图形验收结果。

```text
afterPack → 登记摘要 → 可选 afterSign 即刻检查 → afterAllArtifactBuild 最终核对
  → 隔离启用打包后验收 → Helper 进程与版本核对 → 真实 CLI / node_repl / Helper → 会话停止、进程退出 → 暂存发布
```

## 1. 背景与目标

此前仅 macOS 双架构通过 `cua-helper-v*` 独立发布 Helper，且 Helper 源码与桌面主程序共处同一分支：

1. 主分支计算 `sourceId` 并与线上 Helper Release 交叉比对，任何涉及 `packages/lcode-cua` 或构建脚本的整理都会在桌面发版 CI 触发 `Helper release source does not match this checkout`；
2. Windows 与 Linux 每次桌面打包都在 `desktop-release.yml` 现场编译 Linux `xa11y` 原生插件并重新生成 `resources/tools/cua-helper/runtime-manifest.json`（绑定当前 `electronVersion`），导致每次构建软件时 Helper 产物都会变化且拖慢桌面发版流水线。

本方案确立两个核心目标：

1. **分支级源码解耦**：新增独立无父提交分支 **`cua-helper`**，仅包含 Computer Use Helper 运行时源码、单测、原生 PiP / 签名资源、六平台打包脚本与 `.github/workflows/cua-helper-release.yml`，**不包含任何 LCode 主软件代码**。主分支（`L-GO` / `main`）的 `packages/lcode-cua` 收敛为纯客户端与协议契约包（无 `helper-entry.js`、无 `src/helper/**`、无 `@crowecawcaw/xa11y` 依赖）。
2. **六平台统一线上签名/校验归档引入 + 本地无感构建**：macOS（`darwin-arm64`、`darwin-x64`）、Windows（`win32-x64`、`win32-arm64`）、Linux（`linux-x64`、`linux-arm64`）全部由 `cua-helper` 分支统一构建、校验并发布到 `cua-helper-v<version>` GitHub Release（首发统一版本 **`1.0.7`**）。桌面 GitHub Actions 构建直接拉取并校验线上固定归档原样嵌入，主程序升级不再引起 Helper 字节或签名变化；同时保留本地离线构建与开发回退链路，不妨碍本地项目开发与打包。

---

## 2. 所有者与事件时序

```text
[cua-helper 独立分支（唯一 Helper 产物所有者）]
Helper 源码 + package.json(1.0.13) + pnpm-lock.yaml + mise.toml
  ── git tag cua-helper-v1.0.13 ──► cua-helper-release.yml
       ├─ Job 1: build-linux-xa11y (manylinux_2_28 编译并实测加载 linux-x64 / linux-arm64 .node)
       ├─ Job 2: build (6 平台矩阵原生构建 + 签名/封印 + 归档往返与预检冒烟校验)
       │    ├─ LCode-Computer-Use-1.0.13-darwin-{arm64,x64}.zip (签名 SEA .app + Swift PiP)
       │    ├─ LCode-Computer-Use-1.0.13-win32-{x64,arm64}.zip  (轻量运行时闭包 + 可选 Authenticode + runtime-manifest.json)
       │    └─ LCode-Computer-Use-1.0.13-linux-{x64,arm64}.zip  (轻量运行时闭包 + GLIBC<=2.28 .node + runtime-manifest.json)
       └─ Job 3: publish ──► 发布 6 个 ZIP + cua-helper-release.json (schemaVersion: 2, sourceCommit, sourceId, assets)

[主分支 L-GO / main（客户端契约与桌面安装包消费者）]
packages/desktop/resources/cua-helper-release.json ({ "version": "1.0.13" })
  ├─ GitHub Actions (desktop-release.yml, 6 平台统一):
  │    cua-helper-release-registry.mjs fetch <platform> <arch>
  │      ──► 校验 tagCommit(cua-helper-v1.0.13) === receipt.sourceCommit
  │      ──► 校验 GitHub Release asset digest === receipt.assets[target].sha256 === 本地下载文件 SHA-256
  │      ──► electron-builder afterPack 原样解压嵌入并核对内部 runtime-manifest.json / codesign
  │      ──► electron-builder afterSign 复核嵌入目录摘要未发生任何字节变化
  │
  └─ 本地开发与本地 bundle:desktop（非 CI 无感兼容）:
       ├─ pnpm dev:desktop / typecheck / lint: 直接使用主分支纯客户端 @lcode/lcode-cua，零外部下载阻塞；
       │    若需调试未发布 Helper 源码，支持 LCODE_CUA_DEV_ROOT 指向 cua-helper worktree
       └─ 本地 pnpm bundle:desktop:
            ① 显式 LCODE_CUA_HELPER_ARCHIVE + LCODE_CUA_HELPER_SHA256
            ② 本地已校验缓存 ~/.lcode/cache/cua-helper/1.0.13/<platform>-<arch>/
            ③ 自动从线上 cua-helper-v1.0.13 Release 拉取并写入本地缓存
            ④ 离线或标签尚未推送远端时，自动从 LCODE_CUA_DEV_ROOT 或本地 git 分支 cua-helper 临时构建归档并缓存
```

---

## 3. 分支边界与产物契约

### 3.1 `cua-helper` 独立分支结构与职责

`cua-helper` 为 orphan 分支，目录结构自包含：

- `package.json`（`name: "@lcode/lcode-cua"`, `version: "1.0.13"`, `lcodeCuaRuntime` schema 1）、`pnpm-lock.yaml`、`mise.toml`（锁定 Node 版本）、`tsconfig.json`、`LICENSE`。
- `helper-entry.js`、`xa11y-native-loader.js`、`src/helper/**`、`src/pip/**`、`src/contracts/**`、`src/broker/{broker-protocol,broker-health,broker-client}.js`、`src/testing/**` 及对应单元测试。
- `build/icon.icns`、`build/entitlements.mac.inherit.plist`、`native/macos-cua-pip-presenter/main.swift`。
- `scripts/release-inputs.mjs`、`scripts/macos-helper-app.mjs`、`scripts/node-runtime-assets.mjs`、`scripts/release-artifact.mjs`、`scripts/release-registry.mjs` 及测试。
- `.github/workflows/cua-helper-release.yml`：唯一响应 `cua-helper-v*` 标签推送的发布工作流（主分支删除旧 `.github/workflows/macos-cua-helper-release.yml`）。

### 3.2 六平台归档与收据 `cua-helper-release.json`（`schemaVersion: 2`）

统一收据文件名：`cua-helper-release.json`：

```json
{
  "schemaVersion": 2,
  "version": "1.0.13",
  "sourceId": "<64-hex-sha256-of-cua-helper-branch-inputs>",
  "sourceCommit": "<40-hex-git-commit-of-cua-helper-tag>",
  "assets": {
    "darwin-arm64": { "name": "LCode-Computer-Use-1.0.13-darwin-arm64.zip", "sha256": "<64-hex>" },
    "darwin-x64": { "name": "LCode-Computer-Use-1.0.13-darwin-x64.zip", "sha256": "<64-hex>" },
    "win32-x64": { "name": "LCode-Computer-Use-1.0.13-win32-x64.zip", "sha256": "<64-hex>" },
    "win32-arm64": { "name": "LCode-Computer-Use-1.0.13-win32-arm64.zip", "sha256": "<64-hex>" },
    "linux-x64": { "name": "LCode-Computer-Use-1.0.13-linux-x64.zip", "sha256": "<64-hex>" },
    "linux-arm64": { "name": "LCode-Computer-Use-1.0.13-linux-arm64.zip", "sha256": "<64-hex>" }
  }
}
```

各平台归档内容与不可变性：

1. **macOS (`darwin-arm64`, `darwin-x64`)**：
   - 顶层为已完成代码签名/ad-hoc 封印的 `LCode Computer Use.app`（含 Node SEA 可执行文件、Swift `LCodeComputerUsePip`、`Contents/Resources/runtime-manifest.json`）。其中 `runtime-manifest.json#buildVersion` 与 `Info.plist#CFBundleVersion` 由 `sourceId` 的 SHA-256 前 3 个 16 位大端无符号整数按 `((uint16 % 65535) + 1)` 映射为三段非零版本号（`1..65535`），主分支 `cua-release-import.mjs` 必须使用完全相同的映射公式并由固定向量单测锁定。
   - 桌面包 `afterPack` 原样导入到 `Contents/Resources/cua-helper/LCode Computer Use.app`，`signIgnore` 跳过外层重签，`afterSign` 复核完整 bundle 摘要不变。
2. **Windows & Linux (`win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`)**：
   - 包含 `helper-entry.js`、`xa11y-native-loader.js`、其最小本地 ESM 依赖闭包、`node_modules/@crowecawcaw/xa11y` 与对应单架构原生包 `@crowecawcaw/xa11y-<platform>-<arch>-<abi>`（Linux 强制校验 64 位 ELF 且最高符号版本 `<= GLIBC_2.28`；Windows 支持在配置证书凭据时对 `.node` 执行 Authenticode 签名），以及根目录 `runtime-manifest.json`：
     - 字段集合：`schemaVersion: 1`, `packageName: "@lcode/lcode-cua"`, `packageVersion`, `helperVersion`, `sourceId`, `platform`, `arch`, `entry`, `addon`, `files`（每个文件的精确 `path` 与 `sha256`）。
     - 因 `@crowecawcaw/xa11y` 基于 ABI 稳定的 Node-API（N-API），独立线上归档不再写入与主程序强耦合的 `electronVersion`，从而保证归档解压进 `resources/tools/cua-helper/` 时**零文件改写、跨桌面版本字节恒定**。
   - 桌面包 `afterPack` 原样解压到 `resources/tools/cua-helper/` 并逐文件校验 SHA-256 与 Linux ELF `GLIBC <= 2.28`；`afterSign` 再次校验整个 `resources/tools/cua-helper/` 文件集合与哈希未被打包器改写。
   - `importNodeCuaReleaseArchive` 独占本次临时目录。Windows 构建机上，已校验目录内的文件被短时占用时，仅对最终 `rename` 的 `EPERM`、`EBUSY`、`EACCES` 依次等待 50、100、200、400、800 ms 后重试。重试使用同一对路径，不再次删除目标，不改为逐文件复制；耗尽后抛出最后一次错误。其他错误和非 Windows 构建机立即报错。

```text
afterPack → 解压与校验 → 清理旧目标一次 → rename 成功 → 登记摘要 → afterSign 复核
                                         └─ Windows 短时占用 → 仅重试 rename，超限终止打包
```

### 3.3 主分支客户端契约与运行时校验演进

1. **`packages/lcode-cua`（主分支瘦身）**：
   - 保留 10 个公开导出入口（`.`、`./frame-contract`、`./host-display-contract`、`./request-access-contract`、`./pip-session`、`./pip-session/node`、`./broker`、`./broker/server`、`./broker/ports`、`./broker/helperConstants`）及其纯客户端实现与测试。
   - 将 Host 侧 macOS LaunchServices 引导所需的 `macSocketPeerPid` 与 `readBootstrapFrame` 收敛至 `src/broker/server/macos-bootstrap-peer.js`；`pip-session-node.js` 直接引用纯校验模块 `src/pip/pip-session-validation.js`。
   - 移除 `helper-entry.js`、`xa11y-native-loader.js`、`src/helper/**`、Helper 侧 PiP server/coordinator/presenter、`package.json#lcodeCuaRuntime` 及 `@crowecawcaw/xa11y` 依赖。
2. **第三方开源许可归属（`THIRD-PARTY-NOTICES.md`）**：
   - 虽然 `@crowecawcaw/xa11y@0.15.0` 从主分支 `pnpm` 依赖图移出，最终桌面安装包仍随包分发嵌入的 `cua-helper` 组件。新增 `third-party/cua-helper/sources.json` 并在 `scripts/generate-third-party-notices.mjs` 中与 `mise`、`native-search` 同级生成 `## Computer Use Helper` 许可证声明，确保随包二进制的 MIT 许可文本与哈希校验完整保留。
3. **`packages/services` 运行时清单校验（`windowsCuaDevRuntime.ts`）**：
   - `validateRuntimeManifest` 同时支持新版独立发行清单（含精确 `helperVersion` 与 64 位十六进制 `sourceId`，无 `electronVersion` 字段）与旧版/本地带 `electronVersion` 的清单；其余安全不变量（符号链接拒绝、大小写冲突拒绝、双读 TOCTOU 物理路径与 SHA-256 全量核对、额外文件拒绝）100% 保持不变。
4. **`desktop-release.yml` 简化**：
   - 移除 `build-cua-linux-addon` job 及 Linux 构建机上的 `LCODE_CUA_LINUX_XA11Y_NATIVE_ROOT` 注入步骤。
   - 在六平台 `build` 矩阵统一执行 `node scripts/cua-helper-release-registry.mjs fetch ${{ matrix.os }} ${{ matrix.arch }} "$RUNNER_TEMP/cua-helper"`，写入 `LCODE_CUA_HELPER_ARCHIVE` 与 `LCODE_CUA_HELPER_SHA256`。

---

## 4. 验收场景

1. **分支纯净度与自包含验证**：`cua-helper` 分支为无父提交 orphan 分支，`git ls-tree -r cua-helper` 不含任何 `packages/`、`apps/`、`crates/`、`cfworker-remote/` 等主软件文件；在独立目录检出 `cua-helper` 后，`pnpm test`、`pnpm lint` 及 `win32-x64` 发行归档构建与往返校验全部通过。
2. **主分支零耦合验证**：修改主分支任意业务代码、`packages/lcode-cua` 客户端代码或桌面打包配置，不会改变 `cua-helper-v1.0.13` 收据校验结果；`cua-helper-release-registry.mjs fetch` 仅核对锁定的 `version: "1.0.13"`、远端标签提交、`cua-helper-release.json` 收据与各平台归档 SHA-256。
3. **Windows / Linux / macOS 归档导入与防篡改验证**：单测覆盖六平台归档导入、摘要失配拒绝、错误平台/架构拒绝、路径穿越（Zip-Slip）拒绝、Linux `GLIBC > 2.28` 拒绝、`afterSign` 字节变动拒绝，以及 `windowsCuaDevRuntime.ts` 对独立发行 `runtime-manifest.json` 的启动校验。
4. **本地无感构建与全仓门禁验证**：
   - 用已校验归档验证短时占用后成功导入、持续占用有界失败、目标冲突和非 Windows 宿主不重试。不覆盖重试期间新建的目标。每次导入都清理本轮暂存目录；若清理也因占用失败，单独警告并保留原始导入异常。仅清理失败时仍须阻止打包，避免将临时文件纳入产物。
   - 未设置 `LCODE_CUA_HELPER_ARCHIVE` 且远端尚未发布 `cua-helper-v1.0.13` 时，本地解析器能通过本地缓存或本地 `cua-helper` 分支自动准备归档，不阻塞本地打包；而在 CI 严格模式下缺线上 Release 立即报错中止。
   - 主分支 `pnpm test:release`、`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`node scripts/licenses.mjs check` 与 `pnpm verify:pre-push` 全部通过。
