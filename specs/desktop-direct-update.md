# 桌面跨版本直接升级

## 产品规则与边界

- 当前安装版本与通道最新版本之间不限制主版本、次版本或补丁数量；不要求安装中间版本。
  同架构、同安装格式的完整安装包是唯一安装输入。下载可复用本机基线和旧版 blockmap 以减少网络流量。
  差量缺少基线或失败时，改下本次已核实的同一个最新完整包；完整包路径不依赖历史 Release。
- Windows NSIS 使用原生差量（本机缓存的安装器和独立 blockmap）。Linux AppImage 使用原生差量
  （正在运行的 AppImage 和它的嵌入 blockmap），deb/rpm/pacman 保持完整包。macOS 复用已安装版本
  对应的本机 DMG 缓存和独立 blockmap 重建新版 DMG，继续用现有安装交接。旧客户端或手工安装后的首次
  更新可能要下载完整包。更新不要求经过任意中间版本。
- 更新源继续固定为共享 `LCODE_UPDATE_SERVICE_ORIGIN`，按 stable/preview 和平台架构查询
  最新清单。不根据当前客户端版本拼中间版本，不回退旧更新服务，不绕过 size/SHA-512 校验。
  更新地址是长期兼容接口，后续服务迁移必须保留旧地址的兼容转发。
- `update-available` 只表示上一次检查的结果，不能阻止后续检查：后台轮询允许在 idle、
  update-available、update-downloaded 状态进入；手动检查在 update-available 状态重新读取清单。
  checking/downloading 继续互斥，下载中不替换正在下载的目标；下载完成后的显式安装交互不变。
- 版本比较使用完整 SemVer，保留 prerelease 顺序；例如 `4.0.0-preview.9` 可以替代
  `4.0.0-preview.1`，`4.0.0` 可以替代 preview。同版本及旧版本不能重复下载或降级。
- 手动点击“下载更新”、勾选“以后自动下载并安装更新”触发当前下载，以及后台自动下载，
  都先重新请求当前通道、平台和架构的最新清单，再准入差量或完整下载。例如提示 `3.25.1` 后
  发布了 `3.25.2`，点击下载直接获取 `3.25.2`，同步其版本说明，不请求 `3.25.1` 安装包。
  “最新”以下载前这次清单服务响应为准；不承诺绕过服务端发布缓存。
- 下载前核实失败、无可用更新或最新版已跳过时，不回退下载旧清单里的安装包。
  核实失败保留可重试入口；核实期间禁止重复下载和跳过版本，已开始的下载不被轮询替换。
- 原生签名、平台安装格式和架构边界保持现有约束。Mac/Windows/Linux 安装器仍需各自原生验收；
  下载测试不代表实际覆盖安装已完成。

## 所有者、接口与事件顺序

- Main `autoUpdater.ts` 继续是检查 generation、通道、下载取消令牌与 ready 状态的唯一所有者。
  复用 `checkForUpdateMenuClick`、现有 IPC、`ManifestUpdateProvider` 和下载状态事件，不增加第二套状态。
- Worker 只返回通道最新清单及不可变资产 URL；安装包和 size/SHA-512 仍来自 GitHub Release。
  Renderer 只消费 Main 的状态，不能自行选择版本或安装包。此流程不改 Host/Agent 或手机恢复语义。
- CI 按最终发布字节生成 Windows EXE 和 macOS DMG 的 `.blockmap`，在对应文件清单项声明
  `lcodeBlockMap: true`。AppImage 的 `blockMapSize` 取自最终产物尾部，包括独立补齐的 Linux arm64 清单。
  发布完整包、blockmap 与清单使用同一发行草稿。Worker 既有版本化下载路由覆盖 blockmap；客户端
  使用单一 Range 请求并沿用该入口和完整包地址。
- Main 沿用一次下载意图、取消令牌与 ready 状态。Windows/AppImage 的差量拼合及失败回退由
  electron-updater 持有。macOS 同一下载适配器读旧 DMG 并串流校验新版，取消时终止请求和文件写入，
  不启动完整下载。启动清理只保留当前版本的 DMG 基线与既有待安装缓存。拼合后的文件须达到新版 size
  和 SHA-512 的要求，才可进入 ready。
- macOS 下载适配器以 Range 响应体字节上报差量下载进度，分母为本次计划需要下载的区间总字节数；
  本机复制与 blockmap 请求不计入进度。命中已校验缓存或所有字节都来自本机时，完成校验即进入 ready。
  差量回退时清零进度、切换为完整 DMG 大小，并沿用同一次下载准入和取消令牌。既有 IPC 和 Renderer
  消费同一进度状态。Main 每次记录差量计划或跳过原因，错误回退记录原因及版本，不记录本机路径或请求 URL。
- 检查请求及其异步结果处理由现有 generation 互斥保护；通道切换沿用既有 stale-result 防护。
  重复返回同一清单幂等；已有 ready 版本相同时不重新下载，preview 比较不能抹去 prerelease。
- Main 只暂存一份下载意图（来源、本次核实 generation、是否通过准入），不增加第二套版本状态。
  自动发现更新先结束发现请求及其异步结果处理，再开始下载前核实；核实结果不能递归触发自动检查。
  当前请求 Promise 和结果处理都完成后才释放检查互斥或下载，避免 electron-updater 复用旧的在途请求。
  核实期间切换 stable/preview，先完成通道刷新再核实新通道，旧通道结果不能启动下载。
  此流程不改变 Host/Agent、Desktop continuous 或手机 replayable 的状态与交付语义。
- 旧域名返回 3.16.3 的问题属于既有旧服务的发布兼容边界。本仓库不能修改已安装旧客户端的地址，
  也不控制该旧服务；这批客户端仍需旧入口兼容转发，或手动安装本项目当前发行包后接入长期更新源。
- **全平台更新网络分区统一与代理热同步（2026-12-16）**：`applyDesktopChromiumNetworkPolicies` 同时管理 `defaultSession`、`embedded-browser` 与 `session.fromPartition("electron-updater", { cache: false })`；`electron-updater` 分区在显式配置 `httpProxy` / `httpProxyNoProxy` / `httpProxyCaCertPath` 时严格走该代理与自定义 CA（禁止跳过 TLS 校验），未配置显式代理时走 `system` 系统代理，且 macOS `downloadVerifiedMacUpdate` 复用同一 `electron-updater` 分区 `fetch`，消除 Windows/Linux 更新不走应用代理与 macOS 检查/下载代理分裂。设置页更新代理或证书相关字段时，Main 从 `SettingService` 读取最新权威设置即时重刷三个 Chromium 分区策略。
- **待安装说明恢复后的跨平台安装闭环与强更手动入口（2026-12-16）**：重启应用后由 `pendingPostUpdateReleaseNotes` 恢复的待安装提示被用户点击安装时，三平台统一进入 `downloadAvailableUpdate("restored-pending-install")` 走完整 `beginAutoUpdateCheck` 清单二次核实，并优先命中本地已按 size/SHA-512 校验的缓存包（macOS `userData/updates/mac-<version>/*.dmg`、Windows/Linux `*-updater/pending/*`）。`forceUpdateGuard` 手动升级入口统一指向 `${LCODE_UPDATE_SERVICE_ORIGIN}/download`。
- **全平台多路并发 Range 下载与差量区间合并加速（2026-12-17）**：
  - **单一状态所有者不变**：Main `autoUpdater.ts` 仍是检查 generation、取消令牌、下载进度广播与 ready 状态的唯一所有者；所有并发 Range 请求统一复用 `resolveUpdaterNetworkFetch`（即 `electron-updater` Chromium 分区 `fetch`，严格遵循应用显式代理、自定义 CA 与系统代理）。
  - **三端差量更新并发引擎（Windows NSIS `.exe`、macOS `.dmg`、Linux `.AppImage`）**：在 `computeOperations(oldBlockMap, newBlockMap)` 产出的原始计划之上，执行两级纯函数调度（`parallelRangePlan.ts`）：① 将间隔不超过 `64 KiB`（且合并后单段不超过 `16 MiB`）的相邻 `DOWNLOAD` 区间合并为连续区间，大幅削减跨境小分片 RTT 次数并彻底绕开 `electron-updater` 内置的每 100 分片 `1000ms` 硬编码休眠；② 将超过 `4 MiB` 的大连续 `DOWNLOAD` 区间切分为 `4 MiB` 并行子任务。执行层（`parallelRangeDownloader.ts`）以 **6 路并发 HTTP `Range` 工作协程** 将响应流按确定目标偏移随机写入临时文件（`FileHandle.write`，O(1) 内存占用），同时并行拷贝本地基线块；单分片遇瞬态网络抖动（连接重置、超时、`408/429/5xx`）仅原地有界重试该分片（最多 2 次，回滚该分片进度增量防倒退/超百），无需整包重头再来；全部写入完成后对完整产物校验 `size + SHA-512`（Windows 随后继续走 `NsisUpdater` 原生 Authenticode 签名校验），校验失败或非瞬态 `Range` 不兼容自动清理临时文件并回退同一版本完整包下载。
  - **三端整包多路并发下载（Windows `.exe`、macOS `.dmg`、Linux `.AppImage`/`.deb`/`.rpm`/`.pkg.tar.zst` 及桌面离线直推网关包）**：当目标文件 `size >= 4 MiB` 时，先发出首块 `Range: bytes=0-4194303` 兼做零额外 RTT 的 `206 Partial Content` 能力探测：若服务端返回精确 `206` 与匹配 `Content-Range`，立即拉起其余 5 路（共 **6 路并发** × `4 MiB` 分块）并行随机偏移落盘并在收尾统一核验 `size + SHA-512` 后原子 `rename`；若自定义/测试源忽略 `Range` 直接返回 `200 OK` 整包流，则首块连接零浪费直接流式落盘整包；小于 `4 MiB` 的小文件或测试夹具保持单次普通 `GET`（不附带 `Range` 头）。

```mermaid
sequenceDiagram
  participant UI as Renderer / 检查菜单
  participant Main as Main 更新状态机
  participant Feed as Worker 最新清单
  participant Release as 不可变完整安装包
  UI->>Main: 再次检查（已有旧 update-available 也允许）
  Main->>Main: 现有 generation / 通道准入
  Main->>Feed: 请求当前通道、平台、架构最新清单
  Feed-->>Main: 最新版本 + URL + size/SHA-512
  Main-->>UI: 最新 update-available
  UI->>Main: 下载（手动或自动下载偏好）
  Main->>Main: 合并重复意图，等待已有检查完整收口
  Main->>Feed: 下载前核实当前通道最新清单
  Feed-->>Main: 最新版本 + URL + size/SHA-512
  Main->>Main: generation / 通道 / 跳过版本 / 格式及摘要准入
  Main-->>UI: 更新目标版本与说明，保持下载入口互斥
  alt 当前格式和本地基线支持差量
    Main->>Release: 读取 blockmap 与新版变化区间
    Release-->>Main: HTTP 206 数据
    Main-->>UI: macOS 按变化区间报告下载字节
    Main->>Main: 本地拼合并校验新版完整包
  else 无基线或差量失败
    Main-->>UI: macOS 从零开始报告完整包下载进度
    Main->>Release: 下载同一最新版完整包
    Release-->>Main: 完整字节流
  end
  Main->>Main: 校验并进入 update-downloaded
  UI->>Main: 显式安装
  Main->>Main: 等待现有退出准备，再由平台安装器接管
```

## 验收

1. 从多个相隔较远的版本直接下载同一最新完整安装包。所有历史版本与 `.blockmap` 请求都不可用，
   仍能完成下载并校验摘要；同版本和更高版本不触发降级。
   有匹配基线时直升同一个版本，只取变化区间并验证重建结果；丢失 blockmap、损坏基线或 Range 不可用
   时验证完整包回退。取消后不进入 ready。用相邻真实发行产物测量下载字节和请求数。
   Windows x64 样本 `3.26.3 → 3.26.4` 按最终发布字节生成 blockmap 并计算差量计划：
   完整包 239,267,162 字节，95 个区间合计 78,820,831 字节，两个 blockmap 合计 503,651 字节。
2. 已有中间版本 update-available 时，连续手动检查与下一次后台轮询都能发现更高的最新版本；
   checking/downloading 时不能并发启动新的检查。
3. preview.1 已 ready 后，preview.9 和正式版均能被识别为更新；相同版本不会重复下载。
4. 原生 Electron E2E：隔离用户数据和更新缓存，真实 Renderer 发起再次检查和下载 IPC；
   清单从中间版本推进到跨多个版本的最新版，只下载最新完整包，不执行真实安装器。
5. 既有安装包格式、摘要校验、取消、退出准备和 Worker 清单测试继续通过；执行根 typecheck、lint
   和 changed 架构检查。原生跨版本覆盖安装未执行时明确报告。
6. 发现中间版后直接点击下载，不额外点击检查，必须再次读取清单并只下载最新版；连点只触发一次
   核实和一次下载。核实失败后没有旧包请求，重试必须重新核实；无更新、跳过与通道切换均不得下载旧目标。
7. 已启用自动下载时，发现请求返回后、安装包请求之前仍有独立的清单核实；即使发现结果处理先于
   请求 Promise 完成，也不能复用发现请求、递归检查或下载中间版。Electron E2E 覆盖手动和自动路径。
8. macOS 差量下载含有旧 DMG 复用块时，Renderer 显示变化区间的下载量和总量；重建的 DMG 大小和
   SHA-512 按清单校验。缺少基线或差量回退时显示完整包进度，校验失败后回退从零开始。覆盖取消、
   零变化区间、已校验缓存及跳过或失败原因。Electron E2E 经 Main 和真实下载 IPC 检查弹窗进度。

## macOS 差量进度验证（2026-11-24）

- macOS arm64 正式包 `3.28.1 → 3.28.2` 使用旧 DMG 基线，通过 Electron 请求 49 个区间，
  下载 35,153,660 字节和 661,246 字节的 blockmap，重建并校验 315,955,441 字节的 DMG。
  旧进度将重建字节计作下载量。修复后，Electron E2E 在 Range 响应前验证弹窗分母是差量大小，
  再验证下载请求和最终文件。Windows 上运行了模拟 Darwin 的更新分支，未执行 macOS 原生覆盖安装。

## 下载前核实验证（2026-11-12）

- 新增回归先在原实现失败，复现手动下载使用旧目标、自动下载早于发现请求收口，以及清单失败后仍下载旧包；修复后通过。
- Node 24.21.0 下，Main/更新相关组合验证 51 项中 50 项通过、1 项既有 Chromium helper 按平台跳过。
  覆盖重复请求、两种请求/结果收口顺序、网络及安装包准入失败、error 事件与 Promise 同时失败后的重试、
  无更新、跳过、stable/preview 切换、关闭自动下载偏好，以及摘要校验、取消、缓存清理和退出准备。
- Windows Electron E2E 使用隔离用户目录和更新缓存，实际渲染 `UpdateStatusDialogController`，经过真实
  IPC、Main、ManifestUpdateProvider 和 electron-updater。最终 5 项通过：两组手动下载、已启用自动下载、
  弹窗中勾选自动下载，均在发现 `4.0.0` 后核实并只下载 `8.12.3`；核实未返回时下载和跳过按钮禁用，
  没有安装包请求；完成后核对实际安装包字节。测试通过状态 IPC 等待真实下载完成，不执行安装器。
- Renderer UI 回归入口 `pnpm test:renderer:ui` 11 项通过；根 `pnpm typecheck`、`pnpm lint`、
  `pnpm verify:pre-push` 通过。changed 架构检查 baseline 0、新增违规 0；变更模块为 desktop 与 ui，
  唯一更新所有者仍为 Main，没有新增跨模块接口或依赖。未发布、未覆盖安装本机程序；macOS/Linux 安装交接沿用原流程。
- 本次 6 个文件净增 384 行，主要为 spec 和回归；生产变更只涉及 Main 下载准入与 UI 操作禁用投影。

## 验证（2026-10-31）

- 三个新增回归先在原实现失败，分别复现手动检查固定返回中间版本、available 不轮询和
  preview ready 无法替代；修复后通过。
- Node 24.21.0 下，`node --test packages/desktop/scripts/direct-update.test.mjs packages/desktop/scripts/direct-update.e2e.test.mjs`
  共 9 项通过。Electron 用隔离的当前实现模拟起始版本 1.0.0、3.18.6、3.22.9，经过真实
  Renderer、Main、ManifestUpdateProvider 与 electron-updater 直接下载 8.12.3 的完整测试包；
  断言起始版本、最终版本、全部 HTTP 请求及最终文件字节，禁止历史包、blockmap 与 Range 请求。
- `pnpm test:renderer:ui` 10 项通过，包含新升级 E2E 与既有真实 preload/Renderer 回归。
  Main 边界、退出屏障、进度、平台安装格式、摘要校验、缓存清理、六平台发布清单组合检查
  41 项通过、1 项既有 Chromium helper 按平台跳过；发行安装包准入定向回归另 1 项通过。
- 根 `pnpm typecheck`、`pnpm lint`、改动文件格式检查通过（Lint 在其它并行修改的 plugin-store-toggle E2E 中有 1 条 warning）；changed 架构检查 baseline 0、
  新增违规 0。没有新增状态所有者、跨模块接口或依赖。
- 未发布安装包、未改动旧域名服务，也未执行真实历史安装包覆盖安装；Windows 测试包只用于下载，
  macOS/Linux 原生跨版本覆盖安装仍需平台实机验收。
- 本次受控范围净增 390 行，主要为 spec 与回归测试；桌面更新状态仍归 Main 所有，其它并行改动保留。
