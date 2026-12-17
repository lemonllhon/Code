# 自建 Docker 远控网关与免 GitHub 零打断热更新

## 目标与产品规则

1. **双形态解耦（官方托管 vs 自建纯净网关）**：
   - 官方托管节点（默认 `https://code.lemon.vin`）由 `cfworker-remote` 提供官网、跨平台流式下载代理与 `public-rate-limited` 免 Key 远控隧道。
   - 用户自建节点（Docker / 自有服务器 Node 24 运行时，或 Cloudflare Worker `GATEWAY_MODE=relay-only`）运行**纯净远控网关（Relay-Only）**：不暴露营销官网与桌面安装包代理，仅提供移动端 Web 工作区静态资源（`/p/:roomId`、`/assets/*`）、根路径已授权设备恢复入口（`/`）、远控 WebSocket 隧道（`WS /connect/host`、`WS /ws/pair`、`WS /ws`）、健康与版本检查（`POST /api/health`）、零机密在线探测（`POST /api/room-status`）及受控自更新管理接口（`POST /api/admin/update/*`）。
2. **`REMOTE_ACCESS_KEY` 强制准入边界（自建域名 + 接入 Key）**：
   - 自建网关固定为 `access-key` 模式且 **Fail-Closed**：`REMOTE_ACCESS_KEY` 未配置或长度 `< 32` 时，所有桌面注册、健康检查与管理更新请求一律拒绝（`401` / `503`），绝不退化为匿名开放中继。
   - 桌面端「设置 → 远程控制 → 服务配置」保留自定义 `workerBaseUrl`（`https://` 自建域名，或本地调试 `http://localhost`）与 write-only `接入 Key`（按规范化 origin 加密隔离存储）。
   - `POST /api/health`、`WS /connect/host` 及 `POST /api/admin/update/{apply,upload,restart}` 均必须携带 `x-lcode-remote-access-key`（兼容双读 `x-zcode-remote-access-key`）并通过双 HMAC 常量时间校验。
   - 手机浏览器与 LLink 客户端扫码 `https://<自建域名>/p/<roomId>#c=<capability>` 直连用户自有服务器，沿用一次性 `capability` + 桌面人工确认签发持久 `deviceCredential`，无需在手机侧输入 `REMOTE_ACCESS_KEY`。
3. **免 GitHub / 免 GHCR 边缘更新源与桌面离线直推兜底**：
   - **公网/国内服务器免 GitHub 更新通道**：每次推送 `v*` 发行标签时，CI 自动构建确定性自建网关发行包 `lcode-remote-relay-v<version>.tar.gz` 与清单 `lcode-remote-relay-manifest.json` 并随正式 Release 一起发布。`https://code.lemon.vin` 新增 `GET /api/v1/releases/remote-relay/manifest` 与 `GET /api/v1/releases/remote-relay/install.sh`，将包下载地址统一改写为 `/api/v1/releases/download/v<version>/lcode-remote-relay-v<version>.tar.gz`（经 Cloudflare 边缘零拷贝流式回传，不返回指向 `github.com` 的 `302`）。自建容器默认向 `RELAY_UPDATE_ORIGIN=https://code.lemon.vin` 检查与拉取更新（支持可选 `HTTPS_PROXY` / `HTTP_PROXY`），日常升级无需重新执行 `docker pull`。
   - **纯内网/隔离环境桌面端直推兜底**：桌面端检测到所连自建网关版本落后时，支持在「服务配置」点击「由本机推送更新」——由 Desktop Main 复用 `electron-updater` 网络分区（遵循桌面显式代理与企业 CA 证书）下载并本地校验 `SHA-256` 后，持 `x-lcode-remote-access-key` 与 `x-lcode-bundle-sha256` 直接上传至自建网关 `POST /api/admin/update/upload` 完成离线升级。
4. **更新时正在使用的零打断保证**：
   - **会话与任务零丢失基线**：AI 任务、终端与会话运行时唯一所有者仍是桌面窗口 Host；自建网关只转发二进制帧，并将稳定房间 `hostAuthHash` 与已授权设备 `credHash` 持久化于 `/data/relay.sqlite`（WAL 模式）。
   - **前端静态资源更新（`serverRuntimeSha256` 未变）→ 100% 零断连原子热切换**：新旧版本网关服务端运行时摘要一致而仅 `public/` 移动端前端更新时，网关在校验解压后直接将内存中的活跃静态资源指针原子切换至新版本目录，**不断开任何现有 WebSocket 连接**；同时保留上一版本（`N-1`）的 `/assets/*` 内容哈希文件作为只读回退，防止已打开的旧页面异步懒加载分块时报 `404 ChunkLoadError`。
   - **网关服务端代码更新（`serverRuntimeSha256` 变化）→ 空闲排空（`Idle Drain`）切换**：当 `activeClientConnections + pendingPairingRequests > 0` 时，新版本落盘并进入 `pending_idle`（`pendingRestartVersion`），**绝不主动中断正在使用的远控连接**；待活跃使用计数归零并保持静默 `15s` 后，工作进程以退出码 `75` 通知容器内 `relay-bootstrap` 守护父进程在 `< 300ms` 内拉起新版本，桌面与手机在宽限期内免扫码自动重连。若管理员在桌面设置页显式点击「立即重启切换」，则按显式指令立即执行热重启。
   - **启动健康回滚**：守护父进程监控新版本子进程启动就绪信号；若新版本在就绪前异常退出，自动将 `current.json` 回退至上一已验证版本（或镜像内置 `/app/builtin`）并重启，防止异常包导致远控服务失联。

## 状态所有者与事件时序

| 状态 / 资源                                          | 唯一所有者                                                                          | 持久化位置与边界                                                                                         |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 房间状态、稳定入口 `hostAuthHash`、设备 `credHash`   | `RelayRoomRegistry` + `RelaySqliteStore` (`packages/server/src/remote-relay/`)      | `/data/relay.sqlite`（WAL）；终态清理遵循 `PROTOCOL.md` §10–§13，不存任何会话业务帧                      |
| 多版本前端静态资源与 `N-1` 哈希分块回退              | `RelayStaticAssetManager`                                                           | `/data/releases/v<version>/public` + `/app/builtin/public`；仅保留 `[active, previous]` 两代动态发行目录 |
| 自建网关更新状态机与空闲排空定时器                   | `RelayUpdateManager` + `relay-bootstrap` 父进程                                     | `/data/releases/current.json`；单飞锁防止并发拉取与并发上传冲突                                          |
| 桌面端远控配置、按域名隔离 `accessKey`、网关版本快照 | Desktop Main `desktopRemoteControlController` + `desktopRemoteControlGatewayUpdate` | 系统加密 `CredentialService`；Renderer 仅消费 `RemoteControlTestResult` 与触发受控 IPC                   |

```mermaid
sequenceDiagram
  participant D as Desktop Main (含 Access Key)
  participant CF as code.lemon.vin (Cloudflare 流式源)
  participant S as 自建网关 Supervisor & Worker
  participant P as 在线手机浏览器 / LLink

  D->>S: POST /api/health (x-lcode-remote-access-key)
  S-->>D: {ok:true, selfHosted:true, serverVersion, webAssetsVersion, activeBridges, update}
  alt 在线拉取更新 (自建服务器直连 code.lemon.vin)
    D->>S: POST /api/admin/update/apply (x-lcode-remote-access-key)
    S->>CF: GET /api/v1/releases/remote-relay/manifest + 流式下载 .tar.gz (0 GitHub 请求)
  else 纯内网由桌面推送更新
    D->>CF: 经 electron-updater 代理分区下载 .tar.gz 并本地校验 SHA-256
    D->>S: POST /api/admin/update/upload (x-lcode-remote-access-key + x-lcode-bundle-sha256)
  end
  S->>S: 校验 SHA-256 + 安全解包至 /data/releases/vNext
  alt serverRuntimeSha256 未变化 (仅 Web 前端更新)
    S->>S: 原子切换 active public 指针，保留 previous /assets/* 回退
    Note over S,P: WebSocket 0 断连，旧页面懒加载不 404，刷新即获新版 UI
  else serverRuntimeSha256 已变化 (网关后端更新)
    alt activeBridges > 0 且未强制重启
      S-->>D: state = "pending_idle", pendingRestartVersion = vNext
      Note over S,P: 正在使用中绝不掐断；待连接归零静默 15s 后自动 exit(75) 热切换
    else 当前空闲 或 管理员点击「立即重启切换」
      S->>S: exit(75) -> Supervisor <300ms 拉起 vNext (失败自动回滚)
      D->>S: 30s 宽限内凭同 roomId + hostToken 自动重连
      P->>S: 凭本地 deviceCredential 免扫码重连 + replayable 恢复
    end
  end
```

## 发行包与接口契约

1. **发行产物（随 `desktop-release.yml` 标签构建并纳入 `stage-release-artifacts.mjs --verify-collected` 与 `SHA256SUMS`）**：
   - `lcode-remote-relay-v<version>.tar.gz`：确定性归档，必含 `bundle-meta.json`、`server/relay-bootstrap.mjs`、`server/relay-server.mjs`、`public/index.html`、`Dockerfile`、`docker-compose.yml`、`.env.example`、`install.sh`。
   - `lcode-remote-relay-manifest.json`：`{ schemaVersion: 1, version, proto: 1, bundleFileName, bundleSha256, bundleSize, serverRuntimeSha256, webAssetsSha256 }`。
2. **网关 HTTP 接口扩展**：
   - `POST /api/health`：向后兼容返回 `{ ok: true, authMode, gatewayMode, selfHosted, serverVersion, webAssetsVersion, proto, activeBridges?, update? }`。
   - `POST /api/admin/update/apply`（需有效 `REMOTE_ACCESS_KEY`）：触发单飞在线检查与更新，返回最新 `update` 状态快照。
   - `POST /api/admin/update/upload`（需有效 `REMOTE_ACCESS_KEY`、`content-type: application/gzip` 或 `application/octet-stream`、可选 `x-lcode-bundle-sha256`，请求体 `<= 64 MiB`）：校验并安装上传的发行包，返回 `update` 状态快照。
   - `POST /api/admin/update/restart`（需有效 `REMOTE_ACCESS_KEY`）：当存在 `pendingRestartVersion` 时立即触发守护进程热切换。

## 验收场景

1. **鉴权与安全边界**：未配置或 `< 32` 位 `REMOTE_ACCESS_KEY` 时网关拒绝启动或全部鉴权端点 Fail-Closed；错误 Key 请求 `/api/health`、`/connect/host`、`/api/admin/update/*` 均返回 `401`；归档包含路径穿越 `..`、符号链接、缺失必选成员或 `SHA-256` 失配时在落盘切换前拒绝并清理临时目录。
2. **协议全量兼容与 SQLite 持久恢复**：真实 Desktop `createRemoteControlController` 连接自建网关完成配对、审批改名、多设备并发桥接、`4009` 主动断开、`4007` 撤销、`/api/room-status` 在线探测；网关进程重启后，已协商 `persistentRoom` 的原 `hostToken` 与已授权手机凭据免重新扫码恢复，伪造 `hostToken` 抢占被 `401` 拒绝。
3. **前端零断连热切换与 `N-1` 分块防 404**：在线桥接不断开的前提下安装仅 `public/` 变化的新版本，`index.html` 立即变为新版本，旧版本的 `/assets/old-chunk.js` 仍返回 `200`，活跃 WebSocket 双工帧收发零丢包。
4. **后端更新空闲排空与守护回滚**：存在活跃手机连接时安装 `serverRuntimeSha256` 变化的新版本，网关进入 `pending_idle` 且不断开连接；手机断开并度过静默窗口（或调用 `/api/admin/update/restart`）后自动热重启至新版本；若新版本入口启动崩溃，守护进程自动回滚至上一可用版本并恢复服务。
5. **免 GitHub 更新源与桌面端闭环**：`cfworker-remote` 的 `/api/v1/releases/remote-relay/manifest` 将下载地址改写至 `/api/v1/releases/download/v<version>/...` 流式代理；桌面端「服务配置」展示网关版本对比，支持一键触发网关在线更新、由本机离线直推更新包与立即重启切换。
