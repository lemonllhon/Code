# 安装版远程运行资源发布

## 产品规则

- SSH 已完成环境探测后，发行下载模式的安装版必须能下载当前桌面版本的远程 manifest 与其全部组件。
  默认复用 `LCODE_UPDATE_SERVICE_ORIGIN` 的 `/api/v1/releases/download/v<version>/`
  固定版本入口，资源随桌面 GitHub Release 发布。不得读取 latest 或其他版本资源。
- 显式 `LCODE_REMOTE_ASSET_CDN_BASE_URL` 继续优先；显式 `LCODE_CDN_BASE_URL`
  仍使用原 CDN 的 `/lcode/electron/releases/<version>` 布局。开发态继续优先已有 mock-cdn。
- tag 桌面 job 设置 `LCODE_BUNDLE_REMOTE_ASSETS=0`，只准备本机目标资源；远程资源独立构建，
  不要求每个桌面目标重复构建四个平台的远端二进制。本地 bundle 也默认不携带远程资源，
  使用同版本下载入口；未发布/离线构建可显式设置 1 内置资源，详见 `local-build-remote-assets.md`。
  用户自行构建，当前修复不执行安装包构建或发布。
- `pnpm build:remote-release` 复用 `prepare:remote-assets` 构建四个已支持的远端平台，
  再 staging 到 `packages/desktop/dist/remote-release-assets/`。
- GitHub Release 的资源名必须为单段文件名。staging 使用包含平台、组件和完整 SHA-256
  的 `.tar.gz` 文件名，仅改写 manifest 的 artifactPath，保留版本、mount、内容与 SHA。
- staging 和最终发布都校验 schema、应用版本、平台、完整组件集合、mount、文件存在性、
  归档 SHA 和必需成员。缺失、重复组件、路径越界、摘要错误、缺少必需文件均失败；
  不发布只有安装包或只有 manifest 的半成品版本。
- 旧版本 CDN 缺失不通过跳过 SHA、复制旧 manifest 或重新请求不同制品绕过。
- 混合项目需要 server 的 `executeProjectNative`、动态原生请求/响应接口及 Agent 的 `project/native`、`project/routeNative`。同版本资源也按能力检查；缺失触发既有组件部署，安装后的能力检查通过后才写成功 SHA marker。下载源仍提供旧制品时明确报资源不兼容，不把连接标记为可用后才在发送阶段报通用失败。当前源码的配套远程制品须与桌面一起构建发布；不擅自切换用户的资源下载方式。

## 所有者与接口

| 状态/职责                    | 唯一所有者                      | 接口                                                                |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------- |
| 桌面版本                     | 根 package.json                 | version                                                             |
| 组件定义、必需成员和源归档   | prepare-prebuilds.mjs           | buildRemoteComponentDefinitions / buildRemoteComponentRequiredPaths |
| 发布 manifest 与归档 staging | stage-remote-release-assets.mjs | stageRemoteReleaseAssets / verifyRemoteReleaseAssets                |
| 已发布固定版本文件           | GitHub Release                  | 现有更新服务只转发下载，不保存业务状态                              |
| 下载源选择                   | Desktop remoteCdn               | 显式覆盖 > 显式 CDN > 固定版本更新服务                              |
| 组件 SHA、缓存、安装目录互斥 | 现有 Host / remote deploy       | 继续使用 pinned manifest、组件缓存和 install-root lock              |

```mermaid
sequenceDiagram
  participant Build as 独立远程资源构建
  participant Stage as 发布校验与 staging
  participant Release as GitHub Release
  participant Host as Desktop 窗口 Host
  participant Remote as SSH 安装目录
  Build->>Stage: 当前版本四平台 manifest / components
  Stage->>Stage: 校验完整集合、SHA 与归档成员，生成平铺文件
  Stage->>Release: 与六平台安装包共同校验后上传至草稿
  Release->>Release: 所有资源就绪后公开版本
  Host->>Remote: 环境探测并获取 install-root lock
  Host->>Release: 固定 v当前版本，获取一次 manifest
  Release-->>Host: manifest 与 SHA 校验后的组件
  Host->>Remote: 复用现有 installer 部署并释放锁
```

不改变 workspaceIdentity、remoteSessionId、owner/lease、CommandInbox 或业务同步语义。
Desktop `desktop-continuous` 与手机 `web-remote-replayable` 仍由既有运行时交付，
本次只修改它们启动之前的资源分发。

## 验收

1. 未设置覆盖时，安装版按自身版本从现有更新服务读取 manifest 与平铺组件。
   `v<version>` 下载根不重复追加版本；其他版本的固定根在请求前被拒绝。
2. 自定义 CDN 保持原目录规则及跨版本 components 根；固定 tag 的平铺组件只访问该 tag。
3. 四平台完整夹具 staging 后，所有 manifest 引用均可从同一个固定版本根直接获取。
   将该目录作为 HTTP 资源源，实际 manifest parser/cache 完成 Linux x64 资源下载与物化。
4. 缺 manifest、缺组件、重复组件、版本/platform/mount 错误、越界路径、缺归档、
   SHA 不符或归档缺必需成员阻断 staging / collected 校验。
5. Actions 独立构建远端资源，release 必须等待桌面和远端 job，最终上传前验证两者。
   tag 桌面 job 不重复构建远端资源；本地显式内置模式另按本地构建 spec 验收。
6. 执行发布回归、下载与 cache 夹具、typecheck、lint、changed 架构检查和改动文件格式检查。
   原生打包、真实 GitHub 发布与 SSH 主机验收由用户后续构建验证，单独注明未执行。

## 本地构建与验证记录（2026-10-13）

本地 Windows 与 tag 发行包默认使用同一固定版本下载源选择。
本地未发布构建的内置资源要求由 `local-build-remote-assets.md` 取代；发行下载模式
仍要求对应版本的 Release 资源，不退回旧版本组件。
已有本地资源可以通过 `stage:remote-release` 生成待发布资产，自定义 HTTP 下载根仍可覆盖。

使用 Node 24.21.0 / pnpm 10.34.6 完成以下实际验证：

| 检查                                | 结果                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `pnpm test:remote-assets`           | 18 / 18 通过；包含固定 tag HTTP 重定向、全部 Linux x64 组件下载、实际 cache 物化及复用 |
| `pnpm test:release`                 | 85 项，84 通过，1 项 Chromium 场景按平台跳过                                           |
| Desktop mise / 本地打包边界回归     | 9 / 9 通过，保留原桌面打包入口及独立远程资源准备规则                                   |
| `pnpm typecheck` / `pnpm lint`      | 通过                                                                                   |
| `pnpm architecture:check --changed` | 0 违规，baseline 0，new 0                                                              |
| 改动文件格式检查                    | 通过                                                                                   |
| 发行输入新鲜度                      | 已运行 `node scripts/licenses.mjs notices`；完整发布回归确认原材料债务基线未改变       |

先复现默认 CDN 和重复 tag 路径失败，再实现修复。最终检查过程中曾遇到格式化工具的
Windows 写入失败和源文件截断，已恢复对应源文件及本次改动，定向测试和类型检查重新通过。
发行回归首轮因新增命令使 package.json 输入哈希过期失败，刷新 inventory 后通过。

运行代码净增 201 行，测试及夹具净增 475 行，workflow / 命令注册净增 51 行；
不计文档和工作区其他改动。改动涉及 legacy desktop / server 及非 managed 构建脚本，
没有新增运行时状态所有者；发布 staging 是资源输出的唯一写入方，事件顺序见上图。
未构建安装包、未触发 tag Actions、未修改或部署 Worker、未连接真实 SSH 主机。

## 混合项目运行资源验证（2026-10-22）

- 从安装日志确认旧远端资源缺少 `executeProjectNative`，并用同版本/旧能力夹具复现“SHA 与版本匹配却跳过更新”。补齐 server 与 Agent 能力检查，安装完成后检查通过才写成功 marker；不兼容下载源在建连阶段明确失败。
- `pnpm test:remote-assets` 最终 38/38。新增检查覆盖缺少任一 server 方法、Agent 路由接口、安装前/安装后校验，以及保留远端下载选择时的显式内置资源路径。
- `pnpm build:remote-release` 实际完成，生成并验证 `3.20.3` 的四平台 manifest 和完整组件集合，32 个平铺资产位于 `packages/desktop/dist/remote-release-assets/`。构建复用原 server、Agent 和插件 producer；没有新增发布或下载源。
- 上述为源码、隔离安装/下载测试和本地资源构建；没有替换 `D:\LCode` 安装版，没有上传 CDN/Release，也没有更新真实远端设备。实际使用必须让桌面和远端加载本次配套资源，不能继续使用旧版本号下的旧制品。

## 版本升级增量复用与传输加速（2026-12-17）

### 产品规则

1. **离线语言服务器独立内容寻址（`language-servers` 组件解耦）**：
   - 将约 140+ MB 的内置语言服务器从 `glm` 组件拆分为独立内容寻址组件 `id: "language-servers"`（`mount: "language-servers/<platformArch>"`），远端运行落点保持 `~/.lcode/server/agents/glm/packages/language-servers`，不改变 CLI `bundledServers` 发现路径。
   - `glm` 组件仅携带 `lcode.cjs` 与内置官方插件（`packages/<plugin>`），常规应用升级若仅变更 `server-bundle` 或 `lcode.cjs` 而未变更语言服务器内容，远端与本机均按 `language-servers` 独立 SHA-256 直接复用，单次版本升级下载与上传体积下降约 95%。
   - `glm` 更新 `~/.lcode/server/agents/glm/packages` 时，在事务锁与 staging 目录内将既有 `packages/language-servers` 原子迁入新 staging（`preserveExistingSubdirs`），避免替换插件目录时误删已就绪的语言服务器；兼容不含 `language-servers` 独立组件的旧版 manifest。
2. **消除跨版本盲目清缓存与不变组件重传**：
   - 本机 `remote-assets-cache/components/<id>/[<platformArch>/]<sha256>` 以校验通过的归档 SHA-256 寻址；除用户显式传入 `force: true` 或关键成员缺失外，升级连接多台远端主机必须 100% 复用已校验的本机 SHA 缓存，禁止在 `appVersionChanged` 时删除重下同一 SHA 归档。
   - 远端 `~/.lcode/server/.asset-components/<id>.json` 记录写入时的 `appVersion` 与 `sha256`：`language-servers`、`mise`、`lcode-execd` 等独立组件只要 `sha256` 与必需文件校验通过，跨桌面版本升级零重传；`glm` 在 `sha256` 未变且 `appVersion` 与升级前远端 `lcode-server.cjs` 版本一致（非无标记历史版本覆盖）且能力与必需文件完整时同样跳过重传。
3. **单次批量 POSIX 路径探测**：
   - 远端多文件完整性核验（官方插件、语言服务器、组件缓存与 `mise` 成员）在 SHA 命中后再执行，并合并为单次 `backend.exec` POSIX 批量检查（输出哨兵头与缺失下标），消除每次连接 80+ 次串行 `backend.exists` 造成的约 10 秒 RTT 停顿；非标准测试桩无哨兵输出时回退逐项 `backend.exists`。
4. **6 路并发 HTTP Range 下载、预打包归档直传与大体积 `.cjs` Gzip 上传**：
   - 本机组件缓存下载对非 `bundled` 源且 `>= 4 MiB`、支持 `206 Partial Content` 的归档启用 6 路并发 HTTP `Range` 分片下载（`4 MiB` 分片），不支持 `Range` 时无损回退 `200 OK` 单流；多组件缓存拉取并行执行。
   - 组件缓存落盘时保留已校验的同级 `<sha256>.tar.gz`；`LocalUploadAssetInstaller.installDirectory` 安装完整组件 mount 时校验归档 SHA-256 后直接上传该 `.tar.gz` 解压，消除本机二次单线程 `createTarGzArchive` 重压缩耗时。
   - `LocalUploadAssetInstaller.installFile` 上传 `>= 1 MiB` 的 `.cjs` 文本 bundle（`lcode-server.cjs`、`lcode.cjs`）且 Gzip 压缩率有效时，先本机快速 Gzip 压缩后经 SFTP 上传 `.gz`，远端优先 `gzip -dc`（缺省回退已部署的 `~/.lcode/server/node` `zlib.gunzipSync`）解压至 owner staging 后原子 `mv -f`。

### 所有者与时序

| 状态/职责                             | 唯一所有者                        | 接口 / 落点                                                       |
| ------------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `language-servers` 构建与组件打包     | `prepare-prebuilds.mjs`           | `buildRemoteComponentDefinitions` / `copyLanguageServers`         |
| 发布 staging 完整性校验               | `stage-remote-release-assets.mjs` | `stageRemoteReleaseAssets` / `verifyRemoteReleaseAssets`          |
| 本机并发 Range 下载与归档缓存         | `remoteAssetCache.ts`             | `downloadRemoteAssetWithParallelRanges` / `<componentDir>.tar.gz` |
| 远端组件身份与升级版本血统            | `remoteAssetLiveIdentity.ts`      | `.asset-components/<id>.json`（`id`、`sha256`、`appVersion`）     |
| 批量存在性探测                        | `remoteBatchPathCheck.ts`         | `findMissingRemotePaths`                                          |
| 归档直传、`.cjs` 压缩上传与子目录保留 | `remoteAssetInstaller.ts`         | `LocalUploadAssetInstaller` / `RemoteDownloadAssetInstaller`      |

```mermaid
sequenceDiagram
  participant Host as Desktop 窗口 Host
  participant Cache as 本机内容寻址 Cache
  participant CDN as 固定版本 Release 源
  participant SSH as SSH 远端主机 (~/.lcode/server)
  Host->>SSH: 获取 .deploy.lock，检查 node 与 lcode-server.cjs --version
  Host->>CDN: 获取一次当前版本 manifest-<platform>.json
  par 按需拉取变更组件（如 server-bundle + 轻量 glm）
    Host->>Cache: 按 <sha256> 查验本机已就绪目录与 <sha256>.tar.gz
    opt 本机未命中该 SHA
      Cache->>CDN: >=4MiB 走 6 路并发 HTTP Range (206，自动回退 200)
      Cache->>Cache: 校验 SHA-256，解压并保留已校验 .tar.gz
    end
  end
  Host->>SSH: Gzip 压缩上传 lcode-server.cjs -> 远端解压校验能力 -> 写 server-bundle.json
  Host->>SSH: 检查 glm.json SHA；变更时 Gzip 上传 lcode.cjs + 保留 packages/language-servers 原子替换插件 -> 写 glm.json
  Host->>SSH: 检查 language-servers.json SHA + 单次批量 POSIX 校验 28 个必需文件
  alt language-servers SHA 命中且文件完整
    SSH-->>Host: 0 下载、0 上传，立即跳过 (~140MB 免传)
  else 首次部署或 LSP 制品 SHA 变更
    Host->>SSH: 直传已缓存 <sha256>.tar.gz (免本机二次重压) -> 解压修复执行位 -> 写 language-servers.json
  end
  Host->>SSH: 校验 mise / lcode-execd / 搜索工具 SHA 与单次批量路径探测，释放锁
```

### 验收场景

1. 桌面版本升级（`server-bundle` 与 `glm` 的 `lcode.cjs` SHA 更新，但 `language-servers`、`node-runtime`、`mise`、`lcode-execd`、`bfs`、`ripgrep`、`ugrep` SHA 未变）：仅下载并上传 `server-bundle` 与轻量 `glm`，`language-servers` 及未变工具 **0 次下载、0 次上传**，且升级后 `~/.lcode/server/agents/glm/packages/language-servers` 原生与可移植文件完整保留。
2. 连续连接第二台待升级 SSH 主机：本机 `remote-assets-cache` 100% 命中首台主机已校验的 `<sha256>` 组件缓存，**0 次 CDN 组件重复下载**。
3. 远端任一 `language-servers` 或官方插件必需文件被删除时，单次批量 POSIX 探测准确检出缺失路径并触发对应组件自愈重装；常规重连不再发起 80+ 次串行 `backend.exists`。
4. `>= 4 MiB` 组件归档在支持 `206` 的 HTTP 源上走 6 路并发 `Range` 下载并通过 SHA-256 校验，在仅返回 `200 OK` 的源上自动回退单流；`>= 1 MiB` `.cjs` 经 Gzip 上传后在远端字节级一致还原且不遗留 `.gz` 临时文件。
