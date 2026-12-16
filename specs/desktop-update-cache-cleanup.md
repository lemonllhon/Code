# 桌面更新缓存清理

## 规则与边界

- `autoUpdater.ts` 继续拥有下载、待安装版本、安装交接与启动缓存回收状态。更新安装完成后，
  下一次启动初始化 updater 时，在检查/下载新版本前依次清理两处缓存：
  1. `userData/updates` 内已安装版本及更旧版本的受控目录；
  2. 当前应用对应的 Electron updater `*-updater` 缓存目录内已安装及更旧残留缓存。
- 当前运行版本是安装已成功的唯一依据，不能在点击安装或旧 Main 退出前提前删除安装包。
  两处清理均只使用异步文件 IO；彼此独立执行，单文件或单目录异常不阻断另一处清理、
  启动、检查更新或安装。并发退出/重复启动导致缓存已不存在视为完成；其它错误向 updater
  返回并记录 `warn`，下一次启动继续重试，不使用永久完成标记或超时推测安装完成。

### `userData/updates` 清理规则

- 适用于 Windows、macOS、Linux；只识别应用管理的 `mac-<semver>`、`win-<semver>`、
  `linux-<semver>` 目录。版本按 SemVer 比较，包含 preview，不按字符串或文件时间比较。
- macOS 保留与当前运行版本一致的 `mac-<current>` DMG 作为下次差量更新基线；
  三端均保留高于当前运行版本的未来待安装目录。
- 没有保留目录时，清理后 `updates` 目录为空。保留目录本身；不清理不识别的文件、
  非法版本或目录链接，不扫描或删除目录之外的文件。

### `*-updater` 缓存目录清理规则

- 目录定位：仅读取本应用当前生效的 `app-update.yml`（打包态或 `updateConfigPath` 覆写）或
  `dev-app-update.yml`（开发自动更新态）中的 `updaterCacheDirName`，并结合平台标准缓存根
  （Windows `%LOCALAPPDATA%` / `~/AppData/Local`、macOS `~/Library/Caches`、
  Linux `$XDG_CACHE_HOME` / `~/.cache`）定位 `<baseCacheDir>/<updaterCacheDirName>`。
- `updaterCacheDirName` 必须是单级且以 `-updater` 结尾的安全目录名，拒绝路径分隔符、`..`
  或缺失时回退应用名；严禁通配扫描其它应用或并列安装历史品牌的 `*-updater` 目录。
- `*-updater/pending` 清理规则：
  - 识别常见安装包扩展名（`.exe`、`.AppImage`、`.deb`、`.rpm`、`.pkg.tar.zst`、`.zip`、
    `.dmg`、`.nsis.7z`、`.7z`），先剥离扩展名、`_TEST` 及平台/架构后缀，再按完整 SemVer
    提取版本（兼容正式版与 preview），不将 `-win-x64` 等平台后缀误判为 prerelease。
  - 仅读取普通文件 `pending/update-info.json`（跳过链接）：当 JSON 合法、`fileName` 为单级
    文件名、对应目标在 `pending/` 内作为普通文件存在，且目标版本高于当前运行版本（或文件名
    无有效 SemVer 而无法证明已安装）时，保留该未来待安装文件、`update-info.json` 与
    `pending/current.blockmap`。
  - 已安装版本及更旧版本的安装包（`<= current`）、悬空或损坏/路径越界的 `update-info.json`
    （例如 AppImage 安装 `mv` 移走目标文件后留下的元数据）、无有效保留目标时残留的
    `pending/current.blockmap`，以及所有中断/取消下载残留的 `temp-*` / `<n>-temp-*`
    安装包临时文件，均在启动初始化阶段删除。
  - 没有未来待安装缓存时，`pending` 目录清空并保留目录本身；`pending` 内不识别的普通文件、
    子目录及符号链接/目录链接不受影响。
- `*-updater` 顶层缓存规则（保留当前版本差量基线）：
  - **Windows（`win32`）**：保留顶层单份 `installer.exe` 作为当前版本的 NSIS 差量更新基线；仅当 `installer.exe` 作为普通文件存在且顶层 `current.blockmap` 解压后的块 `sizes` 总和与 `installer.exe` 实际字节数严格一致时才保留 `current.blockmap`，否则在启动清理及 Windows 差量下载前立即移除陈旧/损坏的 `current.blockmap`（防止手动覆盖安装后 `electron-updater` 复用旧版本偏移导致差量拼合 `sha512 checksum mismatch` 并浪费整轮差量流量）。Windows 文件删除对安装器退出瞬间的 `EBUSY`/`EPERM` 执行有界短重试。
  - **macOS（`darwin`）**：当前 macOS 已改用 `userData/updates/mac-<version>` DMG，回收顶层遗留的
    Squirrel.Mac `update.zip` 与 `current.blockmap`。
  - **Linux（`linux`）**：AppImage 使用运行本体嵌入 blockmap，deb/rpm/pacman 不使用外部
    blockmap，回收顶层残留的 `current.blockmap`。
- 安全边界：缓存根、`pending` 目录或待删目标为符号链接/目录链接时一律跳过，不遍历且不改动
  链接目标字节；所有删除路径必须满足直接子项约束。

## 所有者、接口与事件顺序

- 唯一状态所有者：`packages/desktop/src/main/autoUpdater.ts`（持有初始化顺序、当前版本解析、
  检查/下载/待安装状态机与错误日志上报）。
- 文件系统适配器：`packages/desktop/src/main/updateCacheCleanup.ts` 提供
  `cleanupInstalledUpdateCache`、`resolveElectronUpdaterCacheDir`、
  `cleanupElectronUpdaterCache` 与 `cleanupStartupUpdateCaches`，不引入新状态所有者或跨模块依赖。

```mermaid
sequenceDiagram
    participant O as 旧版 Main / 安装器
    participant N as 新版 Main（更新状态所有者）
    participant U as updates 文件适配器
    participant E as *-updater 文件适配器
    O->>O: 保留下载包，完成安装交接（Windows 覆盖写入 installer.exe 基线）
    N->>N: 成功启动，读取真实运行版本
    N->>U: 删除 userData/updates 已安装及更旧受控目录（macOS 保留当前 DMG）
    U-->>N: 完成 / 可重试错误（warn）
    N->>E: 按 app-update.yml 定位 *-updater，清理 pending 残留与非当前平台顶层旧缓存
    E-->>N: 完成 / 可重试错误（warn，Windows 保留 installer.exe + current.blockmap）
    N->>N: 原有检查、差量/完整下载与待安装状态机
```

## 验收

1. `userData/updates`：多个历史版本和当前版本清空（macOS 保留当前 DMG 基线）；未来版本保留，
   重新运行幂等。
2. 正式版、preview 及 `3.19.10` 等版本按 SemVer 顺序处理；非法版本与平台后缀不误删。
3. `*-updater` 路径解析：覆盖 Windows / macOS / Linux 缓存根、`app-update.yml` /
   `dev-app-update.yml` / 覆写路径；缺失配置、非法或非 `-updater` 目录名、路径穿越均安全跳过。
4. `*-updater/pending`：
   - 成功更新后删除当前及更旧安装包（含 `.exe`、`.AppImage`、`.deb`、`.rpm`、`.pkg.tar.zst`、
     `.zip`、`package-*.7z`、`_TEST`、preview）、`update-info.json`、`current.blockmap` 与
     `temp-*` / `<n>-temp-*` 临时文件，`pending` 目录清空且幂等。
   - 存在未安装的未来版本待安装包时，保留该未来包、`update-info.json` 与 `pending/current.blockmap`，
     同时仍清理更旧安装包与 `temp-*` 残留。
   - `update-info.json` 悬空（如 AppImage 已移走）、JSON 损坏或路径越界时仅安全清理元数据，
     不影响目录外文件。
5. `*-updater` 顶层基线：Windows 保留 `installer.exe` 与 `current.blockmap`；macOS 回收遗留
   `update.zip` 与 `current.blockmap`；Linux 回收残留 `current.blockmap`；未知文件与目录保持不变。
6. 缓存根不存在、根/`pending`/目标文件为符号链接或目录链接时安全跳过，链接目标字节保持不变。
7. updater 初始化在首次检查前等待两处清理；任一清理失败记录 `warn` 且不影响另一处清理和后续检查更新。
8. Electron E2E（Windows 隔离 `LOCALAPPDATA` + `app-update.yml`）：更新到新版本启动后，
   `*-updater/pending` 中的已安装安装包、旧安装包、临时文件与元数据被清空，顶层 `installer.exe`
   保留且后续跨版本差量更新（HTTP 206 Range）继续通过；若 `pending` 含未来待安装版本则启动后保留。

## 验证（2026-12-08）

- 桌面更新单测与运行时组合验证（`updateCacheCleanup.test.ts`、`verifiedUpdateArtifact.test.ts`、
  `macDifferentialUpdate.test.ts`、`macUpdateInstall.test.ts`、`direct-update.test.mjs`、
  `auto-update-progress.test.mjs`、`update-startup-shutdown.test.mjs`、`main-runtime-boundaries.test.mjs`、
  `scripts/release-artifacts.test.mjs`）共 86 项：85 项通过、1 项既有 Chromium helper 按环境变量跳过。
  新增覆盖 `*-updater` 路径解析、三平台 `pending/` 清理与未来待安装保留、损坏/越界/悬空 `update-info.json`、
  `temp-*` 临时文件、Windows 差量基线 `installer.exe` + `current.blockmap` 保留、macOS/Linux 顶层旧基线清理、
  目录链接安全边界、启动初始化等待与错误隔离。
- Windows Electron E2E（`packages/desktop/scripts/direct-update.e2e.test.mjs`）9 项全部通过：
  - `3.26.0 (delta)` 启动后自动清空 `*-updater/pending` 内已安装、更旧安装包、临时文件与元数据，
    同时保留顶层 `installer.exe` 并完成 `3.26.0 → 8.12.3` HTTP 206 Range 差量下载；
  - `3.26.3 (pending-future)` 启动后保留未安装的 `8.12.3` 未来待安装包及 `update-info.json`，
    清理同目录旧包与临时文件，并在点击下载时直接命中本地缓存（0 次安装包 HTTP 请求）。
- 根 `pnpm typecheck` 通过；改动 7 个文件 `oxfmt --check`、`oxlint` 均 0 错误 0 告警；
  `pnpm architecture:check --changed` 0 违规（baseline 0、new 0）；`packages/desktop` `knip` 无新增未使用文件/导出。
  根 `pnpm lint` 在既有无关本地改动（`packages/desktop/.iced-host/*` 与 `packages/web/test/conversation-reading-preview.test.mjs`）处失败，
  `packages/formal-proof` 与 `apps/lcode-cli` lint 通过。
- macOS/Linux 原生覆盖安装未在实机执行，由临时目录与隔离配置单测覆盖其路径及清理行为。

## 验证（2026-10-20）

- 3 个文件系统场景通过，覆盖三平台受控目录命名、当前/历史/未来版本、preview、幂等、未知文件
  与 Windows junction；并执行 6 项既有安装包选择、完整性校验及取消清理测试。
- 根 typecheck/lint、改动格式与架构检查通过。Windows 临时目录实测，macOS/Linux 原生更新安装
  尚未实机验证；未修改真实 updates 目录或发布安装包。
