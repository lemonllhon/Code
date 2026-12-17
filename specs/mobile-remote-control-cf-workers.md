# 社区版移动端远程控制(CF Workers 隧道)

当前规则扩展为电脑、手机等多设备同时接入，见 [多设备远程控制](remote-control-multi-device.md)。
本文原先的一次性链接与单桥约束仅适用于未协商 multiDevice 的兼容房间。

## 目标与边界

1. 社区版自研移动端远程控制:桌面端(本项目构建)与手机之间用 Cloudflare Worker(`cfworker-remote` 仓库,经 GitHub 连接 Workers Builds 自动部署)做**隧道**。桌面端只做出站连接,无需公网 IP/端口转发,任意地点、任意时间可连。
2. 交互形态对齐官方:提供「基础设置 → 远程控制」设置段,同时保留侧栏 footer 快捷入口;桌面生成二维码或可复制链接,手机扫码/打开链接 → **双方授权** → 手机获得与官方一致的远程控制能力,且**权限与桌面使用者完全对等(镜像)**:桌面能使用的功能,手机同样可以使用,不另做缩减版界面或只读模式;断线后按 web-remote-replayable 恢复。
3. Worker 只做鉴权、配对、心跳、桥接转发与房间生命周期管理,**不保存任务队列、快照、消息内容等业务状态**;桌面不为本功能另起 Agent、Local Host 或远程会话,手机 attachment 到已有窗口 Host,复用会话运行时。
4. v1 明确不做:端到端加密(Worker 以 TLS 终止 + 鉴权转发,可见帧内容);离线推送;多桌面账号体系。

## 总体架构与所有者

```text
┌────────────────────┐  WSS 出站 /connect/host(每房间 host token)    ┌────────────────────┐  WSS /connect/client  ┌────────────────┐
│ Desktop Main        │ ────────────────────────────────────────────▶ │ CF Worker           │ ◀─────────────────── │ 手机 Web(PWA) │
│ (本项目构建)         │ ◀────────────────── 桥接帧(授权后) ─────────── │ cfworker-remote     │ ───────────────────▶ │ 扫码/链接打开    │
│ 鉴权·配对·attachment │                                               │ DO:房间/桥/凭据哈希  │                      │ replayable 客户端│
└─────────┬──────────┘                                               └────────────────────┘                      └────────────────┘
          │ MessageChannel port(仅本地)
┌─────────▼──────────┐
│ 窗口 Host(已有)     │  手机 = 新的远端 attachment,复用 v4 会话运行时
└────────────────────┘
```

- **Worker(唯一新组件)**:房间状态唯一所有者(房间映射、capability 哈希、设备凭据哈希、TTL)。Durable Object 每房间一个实例;桥接为逐帧透传,不解析业务消息。
- **Desktop Main**:出站连接所有者、配对确认所有者、attachment 调度所有者。把手机侧帧泵入窗口 Host 的 attachment port;不承载任务/会话业务状态。
- **窗口 Host(现有)**:会话运行时唯一所有者;手机作为带 `clientMode=web-remote-replayable` 档位的可信连接接入(v4 连接作用域既有权威面,不新增第二写入路径)。
- **手机**:replayable 客户端;断线重连与恢复走既有 web-remote-replayable 语义。

### 托管服务认证与多人隔离

- 官方托管地址固定为 `https://code.lemon.vin`;本地未保存 Worker 地址或旧值为空时回填该地址。官方托管服务不要求用户填写接入 Key，但设置页在该地址下仍必须允许输入、粘贴和保存用户自己的 Key；空 Key 继续走托管公开模式，已保存 Key 则由 Main 作为可选请求头发送，供同域名的私有/自管部署使用。
- **禁止**把官方服务的全局共享 Key 写进源码、GitHub Actions、安装包、混淆字符串或客户端凭据库。客户端可解密/使用的共享秘密都可被提取,不能作为多人服务的安全边界。
- 新房间由 Desktop Main 独立生成 128-bit `roomId` 与 256-bit `hostToken`，capability 每次开启/刷新重新生成。协商 `persistentRoom` 后，房间身份和监听意图保存在 Main 现有加密凭据存储中，正常退出后恢复，手动停止/禁用后不自动恢复；停止后再开启仍保留原设备授权。host token 不进入二维码、配对 URL、Renderer、日志或明文配置。DO 首次 host 接入原子绑定其哈希；已授权稳定房间停止后仍保留身份绑定，详见 [桌面重启恢复](./remote-control-desktop-restart.md)。
- 官方托管 Worker 采用显式 `public-rate-limited` host admission:无共享客户端秘密,按稳定安装 ID 与网络来源两层限速;任一限速 binding 缺失时 fail-closed。该模式即使收到用户配置的可选 Key 也不以它放行或绕过限速。自建 Worker 与自建 Docker 网关默认强制为 `access-key` 模式,空 Key 或错误 Key 拒绝连接；自建 Docker 部署、免 GitHub 边缘热更新、桌面离线喂包更新与在线会话零打断切换规则见 [自建 Docker 远控网关与安全热更新](./self-hosted-remote-relay.md)。
- `idFromName(roomId)` 只决定每房间 DO 路由;用户状态、设备凭据、失败计数和 socket 不得进入全局对象。随机 roomId + 每房间 hostToken 共同保证不同安装之间不冲突、不串房。
- 单个 Desktop Main 进程仍只拥有一个活动配对房间;多个窗口同时点击开启时以最后一次用户意图为准,旧 start 在出站前返回 `PAIRING_REQUEST_SUPERSEDED`,不得留下孤儿隧道。不同安装/用户进程之间互不共享该状态。

## 双方授权与配对时序

```text
桌面                       Worker(DO)                      手机
 │ ①开启等待:生成 roomId+一次性 capability(30s,consume-once)
 │ ②WSS /connect/host(接入Key) ──▶ room.create{roomId,capHash,ttl}
 │                                ──▶ room 注册完成(ready)
 │ ③显示二维码/链接:https://<域名>/p/<roomId>#<capability>
 │                                 ◀── ④扫码 GET /p/<roomId>(SPA)── │
 │                                 ◀── ⑤WSS /connect/client + cap ── │
 │                                (校验 capHash:一次性、TTL、失败计数)
 │ ◀── pairing.request{设备名/UA} ──▶                                 │
 │ ⑥桌面用户确认(允许此设备) 或 拒绝                                    │
 │ ── pairing.accept ─────────────▶ 建桥(双向透传) ────────────────▶ ⑦双方授权完成
 │                                签发设备凭据(哈希存 DO,TTL)          │
 │ ⑧Main attachment 调度:attachRemoteWorkspaceSessionHost ──▶ 窗口 Host
 │ ⑨心跳保活;断线后手机凭设备凭据重连 → 桥重建 → replay 恢复
```

- 授权是**双向**的:手机须持一次性 capability(来自二维码,URL fragment 传递不进服务器日志);桌面用户须显式确认该设备(或比对 PIN)。任一环节缺失不建桥、手机拿不到任何会话数据。
- 连续配对失败达到阈值(默认 5 次)房间立即作废;配对链接默认 5 分钟过期。
- 重连不重复人工确认:已授权设备凭设备凭据重连;桌面「停止」或吊销设备后,现有连接立即断开、凭据失效。

## cfworker-remote 设计(空仓库起步)

- 技术形态:Workers + Durable Objects(每房间一个 DO 实例)+ Workers Static Assets(托管移动端 SPA);`wrangler.jsonc` 声明 DO binding,GitHub 连接后由 Workers Builds 在 push 时自动部署。
- 端点:`GET /`(移动端 SPA)、`GET /p/:roomId`(配对深链,同一 SPA)、`WS /connect/host`(桌面,官方托管模式凭每房间 hostToken + 限速;自建模式另需接入 Key)、`WS /connect/client`(手机,凭一次性 capability 或设备凭据)。可选 `POST /api/health` 供设置页「测试连接」。
- DO 内状态仅限:roomId、capHash、过期时间、已配对设备凭据哈希(含设备名)、双向 socket 引用、失败计数。TTL 到期与房间关闭即清理;不落 KV/R2 的业务数据。
- 透传规则:授权前仅允许配对控制帧;授权后所有帧双向透传,不解析、不缓存消息内容;心跳由两端各自与 DO 维持,DO 负责断连检测与对端通知。
- Hibernatable WebSocket 关闭回执:`Room.webSocketClose(ws, code, reason, wasClean)` 在完成 `handleSocketDown(ws)` 断连状态更新后,必须调用 `ws.close(reciprocalCode, reason)`(`1000` 或 `3000..4999` 原样回传,`1005`/`1006` 等 RFC 6455 保留码归一化为 `1000`)完成双向 Close 握手回执,防止 `workerd` 因缺少服务端回执将已关闭连接保持半开等待 10 秒超时。
- 桌面更新清单服务(2026-09-29 追加,2026-12-16 升级为边缘流式代理,契约见 cfworker-remote/PROTOCOL.md 更新章节):`GET /api/v1/releases/electron/manifest?platform=<os>-<arch>&channel=<1|3>` 代理 GitHub Release 上的 `latest-<os>-<arch>.yml` 并把文件 URL 改写到 `GET | HEAD /api/v1/releases/download/<tag>/<文件名>`(由 Worker 服务端跟进 GitHub 跳转并以 `ReadableStream` 零拷贝流式回传二进制字节,保留 `Range` → `206 Partial Content`、`Content-Range`、`Accept-Ranges` 与原始 `.blockmap` 字节以无损加速三端差量更新);stable 直接读取 GitHub `releases/latest/download`，不依赖 Releases API 匿名限额，preview 才查询 release 列表；旧单文件下载路径保留短期兼容。服务无状态、带短缓存,不改动版本与校验和。桌面端自动更新源随之从产品服务端切换到该域名(`https://code.lemon.vin`),发布 specs/github-actions-desktop-release.md 同步要求 Release 上传 `latest-<os>-<arch>.yml`。

## 桌面端改动

1. **设置(基础设置 → 远程控制)**:启用开关;Worker 域名;自建 Worker 接入 Key(凭据保存复用 `remoteWorkspaceHistory` 的凭据集中管理机制,不进明文配置);安全隐私——允许新设备配对开关、已授权设备列表(名称/授权时间/最近在线)+吊销、配对链接有效期、空闲自动断开;「测试连接」。对应 `packages/ui/src/settings/settingsPageConfig.ts` 的 `BASE_SETTINGS_SECTIONS`(basics 组)注册 section。
   - **双入口规则(2026-09-29)**:`remoteControl` 必须显示在设置侧栏「基础设置」组;同时保留 `WorkspaceSidebarFooter` 中「连接使用」与设置齿轮之间的手机图标快捷入口。快捷入口继续弹出 `MobileRemoteControlPanel`;弹框内「远程控制设置」仍经 `setPendingSettingsSection("remoteControl")` + `openSettingsTab()` 直达同一分区。两处入口只复用同一 `useRemoteControl`/Main 配置事实源,不复制状态。入口平台门禁与分区注册同源(仅桌面平台三布尔任一为真);Web/手机视图均不注册分区、不显示 footer 入口。
   - **页脚连接指示**在弹框关闭时继续接收 Main 的配置快照和配对状态推送。手机快捷入口通过图标和提示区分启用、等待连接、待授权、已连接、重连中、已停止和禁用。尚未读到 Main 状态时显示「状态未知」。入口与弹框使用同一订阅。
   - 官方托管地址为空时使用 `https://code.lemon.vin`。任何有效 Worker 地址（含默认地址）下 Key 输入、粘贴和保存始终可用；默认地址留空可直接使用，用户保存 Key 后，Main 在「测试连接」和 host 隧道握手中都发送该 Key。非默认自建 Worker 仍要求先保存 Key。主开关的前置条件为“有效 Worker 地址 + (默认地址或已保存 Key)”。
2. **配对面板**:对齐截图形态(等待手机连接/已就绪/停止/刷新二维码/复制链接);「开启等待」驱动 Main 出站注册并生成二维码;「停止」关闭房间并断开出站。状态未知时「开启等待」先由 `RemotePairingPanel` 的单一本地布尔状态打开二次确认，再在确认后调用既有 `onStart`;取消不能触发 Main 命令。该确认框从 footer Popover 内触发时，层级必须满足“父 Popover < 确认遮罩 < 确认内容”，确认内容不得被自己的遮罩覆盖，也不得产生无法点击的残留遮罩。
3. **Attachment 接线**:Main 收到配对完成事件后,经 `attachRemoteWorkspaceSessionHost`(`desktopRemoteSessions.ts:832`,现为已实现无调用方)把手机接入窗口 Host——这将是该入口的首个生产调用方;Main 维护「Worker WS ↔ attachment port」的帧泵,只做转发。
4. Main 在桌面退出/禁用功能时主动关闭房间并断开出站;接入 Key 与设备吊销列表本地持久化。接入 Key 始终 write-only，不回读明文、不写日志，也不因 Worker 地址等于默认域名而丢弃。

### 可选接入 Key 的状态与发送时序

- Main 按规范化的 Worker origin 使用接入 Key。旧格式 Key 仅沿用当前地址，首次切换前由凭据存储绑定原地址；保存新 Key 时绑定本次地址。切换地址不能将原 Key 用于新站点的健康检查或握手，缺少 Key 的自建站点须重新提供。
- 保存服务地址或 Key → Main 使旧启动失效并停止旧房间 → 以新配置重新检查资格。快照只为地址一致的房间生成链接。验收覆盖地址切换、旧格式 Key、无 Key 的自建地址及同地址换 Key。

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as Renderer 设置页
  participant M as Desktop Main
  participant V as 系统凭据存储
  participant W as Worker
  U->>R: 在任意 Worker 域名粘贴 Key
  R->>M: config-set(accessKey)
  M->>V: write-only 保存
  U->>R: 测试连接 / 开启等待
  R->>M: 发起操作
  M->>V: 读取可选 Key
  M->>W: health/host 请求（有 Key 时携带请求头）
  alt public-rate-limited
    W-->>M: 忽略 Key 的授权意义，继续执行双层限速
  else access-key
    W-->>M: 恒定时间校验 Key
  end
```

## 移动端

- 手机后台恢复与关闭页面后免重复授权重连遵循 [手机远控恢复规格](./mobile-remote-reconnect.md)。用户已选择记住设备；持久化、旧键迁移、失败清理及 Main reconnecting 状态只有各自一个所有者。

- 载体:`packages/web` 完整客户端的构建产物(**镜像 UI**),由 Worker 静态资源托管;新增配对深链接入——从 `/p/<roomId>#<capability>` 深链读取配对参数,完成双方授权后按既有 connectViaWebSocket 流程连到同源 WS。
- 权限镜像:命令面与桌面使用者一致,不做额外缩减;仅 desktop-continuous 专属能力(如视频 preview)按既有档位门禁如实降级。断网重连后按 web-remote-replayable 恢复,已结算事实不丢、可 replay 补齐。
- 启动渲染门禁(2026-09-28 黑屏诊断补充):桌面专用的启动 loading 门禁(`shouldShowRootStartupLoading`)只覆盖桌面,Web/手机在启动解析(鉴权/provider/会话恢复,均经 CF 桥,RTT 显著放大)完成前会落到「无 workspaceShellPath」分支。该分支禁止渲染空 RootShell(表现为整页黑屏),必须渲染与桌面一致的 `RootStartupLoading` 启动页,直至 welcome/工作区内容就绪。
- RPC Initialize 时序(同日诊断补充):host 侧 ChannelServer 仅在创建时发送一次 Initialize,而配对确认触发的 attach 早于手机数据套接字接入(Worker 按 §2.3 原语义丢弃早期帧),60s 宽限内的 resumed 重连又复用 attachment 不重建 ChannelServer——两者都会让手机端全新 ChannelClient 永久停在 Uninitialized,所有 RPC 排队,镜像永远不渲染。修复:(a) Worker 对桥接建立窗口内的 host→手机帧做有界缓冲与回放;(b) resumed 桥接时桌面经 `resend-service-port-init` 请求 host 重发 Initialize。

### 生产构建的国际化上下文

2026-11-27 在本地托管 v4.1.8 Worker 发布静态资源时，已复现配对成功后的 `useLCodeIntl` 崩溃。产物中工作区 hook 与 Provider 使用两份上下文；保留包链接路径的生产构建可稳定重现这一模块身份分裂。

Web 配置是 UI 模块路径的唯一所有者。构建时，`@lcode/ui` 及其公开子入口按当前检出的 UI manifest 解析，与 UI 内部的 `@/` 源码别名共用同一目录。即使依赖链接保留路径身份或工作树复用已安装依赖，同一页面也只创建一个 `LCodeIntlProvider` 上下文。禁止通过 hook 的默认值掩盖 Provider 失配。

```mermaid
sequenceDiagram
  participant W as Worker 静态资源与配对
  participant P as 浏览器配对页
  participant U as Web 工作区
  participant L as UI 国际化上下文
  W-->>P: 下发同一构建的页面，完成授权与数据桥
  P->>U: 挂载工作区根
  U->>L: Provider 写入语言状态
  U->>L: 工作区读取同一上下文并渲染
```

首次配对与保存设备授权后的重连均须进入真实工作区入口。验收以生产 Vite 产物在 `/p/<roomId>` 的 Chromium 测试为准，显式保留 workspace dependency 链接路径，覆盖 390px 和 1280px、首次配对和无 capability 重开。授权、重连、Host attachment 及 Desktop continuous / Web replayable 投递沿用既有所有者和时序。使用 `node --test packages/web/test/mobile-pairing-production.test.mjs` 可单独运行生产入口回归。

### 移动端配对轻量启动与静态资源缓存

2026-12-15 实测线上 `/p/<roomId>` 入口时，`main.tsx` 在分流到 `MobilePairingPage` 前即静态导入完整 `@lcode/ui` 桶入口与全量样式表，导致手机端必须先下载约 10 MB（压缩后约 2.7 MB、43 个模块文件）才开始建立 `/ws/pair` 套接字；且 Worker 对 `/assets/*` 返回 `Cache-Control: public, max-age=0, must-revalidate`。直连 Cloudflare 延迟高或丢包时，移动端长时间停在静态狐狸启动页无法进入桌面授权流程，直至二维码过期。

- `/p/<roomId>` 入口必须在加载完整 `@lcode/ui` 工作区包之前渲染 `MobilePairingPage` 并建立 `/ws/pair`（或已授权 `/ws`）连接；配对壳不依赖 `@lcode/ui` 根入口或全量 `styles.css`，只使用内联主题种子变量自包含渲染。
- 完整工作区壳（`Root`、`LCodeIntlProvider`、`@lcode/ui/styles.css` 等）拆为按需异步模块：进入等待桌面确认或建桥阶段后再在后台并行预加载，避免与配对握手争抢首包带宽；若数据通道已就绪但工作区壳尚未加载完成，配对页展示“正在加载工作区界面…”状态；若工作区脚本加载失败，展示可重试提示而不丢失已建立的连接或凭据。
- `packages/web/index.html` 启动壳在入口脚本执行前展示本地化加载提示；当入口脚本加载失败或长时间未启动时，直接在页内显示错误提示与重试按钮，不再静默停留在静态图标。
- `cfworker-remote` 入口对内容哈希静态资源路径 `/assets/*`（仅 `200` 且非 HTML 响应）设置 `Cache-Control: public, max-age=31536000, immutable` 与 `X-Content-Type-Options: nosniff`；HTML 回退响应保持 `Cache-Control: no-cache` 以便部署即时生效。
- 拆分后的工作区壳仍经由 Vite 统一 `@lcode/ui` 别名解析，保持单一 `LCodeIntlProvider` 上下文实例不变。

### 桌面端在线状态、设备管理与标签化设置页重构（2026-12-15）

- **唯一状态所有者与实时投影**：Desktop Main 持有远控配置（含可选自定义 `desktopName`）、加密授权设备表（含桌面权威 `deviceName` 与 `clientKind`）和实时桥接表；每次连接/断连/重连/审批/重命名/断开/撤销均经 `lcode:remote-pairing-state` 广播含完整 `devices` 实时投影（`online` / `reconnecting` / `offline`、`connectedAt`、`clientKind`）与 `connections` 列表。`getConfigSnapshot` 在房间未运行时明确返回 `pairing: { state: "stopped" }` 与完整 `devices` 快照，不再把初始空闲态误报为「状态未知」。
- **单设备操作全集**：
  - 审批卡片支持直接编辑设备名称后允许（`decidePairing({ requestId, accept: true, deviceName? })`）；
  - 已授权/在线设备列表支持随时**重命名**（`lcode:remote-device-rename`，持久化并同步 Worker `device.rename`）、**断开本次连接**（`lcode:remote-device-disconnect`，以 `4009` 断开传输但保留授权）、**撤销授权**（`lcode:remote-device-revoke`，以 `4007` 永久撤销）。
- **设置页三标签页与顶部状态栏**：
  - 顶部固定状态头栏展示「启用远程控制」主开关、实时房间状态、当前在线设备名称摘要与「开启/停止监听」快捷按钮；打开主开关且存在可用镜像 target 时自动启动配对房间，关闭主开关立即停止。
  - 下方拆为 3 个标签页避免长页滚动：**「设备与配对」**（默认：待确认审批 + 按在线优先排序的统一设备列表 + 紧凑扫码卡片）、**「服务配置」**（本机显示名称、Worker 地址、接入 Key、测试连接）、**「安全策略」**（允许新设备、配对有效期、空闲自动断开、隐私说明）。修改 `idleDisconnectMs` 热更新空闲定时器，修改 `workerBaseUrl`/`accessKey`/`desktopName` 同步生效。
- **侧栏快捷入口实时感知**：`WorkspaceSidebarRemoteControl` 显示在线设备数角标或待审批提示点，Tooltip 直接展示当前在线设备名称列表，弹框共享同一份 Main 状态并支持快速审批命名、查看在线设备与单设备断开。
- **手机浏览器（`packages/web`）断链与桌面名体验**：消费 `bridge.open.desktopName` 更新文档标题；已接管工作区收到 `4009`（桌面主动断开）、`4007`（桌面停止/授权撤销）、`4008 replaced`（同设备新连接接管）或 `4004` 时渲染非破坏性状态浮层与一键重连，不再静默僵死。

### 移动端宿主桥接：工作区实时摘要、返回手势委派与客户端设备名（2026-12-16）

- **只读工作区实时摘要（`window.__lremoteWorkspaceSummary`）**：
  - 仅在远控移动端作用域（`remoteBrowserNavigationScope` 存在）挂载 `RemoteMobileHostBridge`，从既有唯一状态源（`tabStore` 当前激活工作区、`lcodeSessionStore` 任务运行态与权限/问答请求、`gitRepositoryCache` 当前工作区分支缓存）派生只读摘要：
    `{ workspaceName: string | null, gitBranch: string | null, agentState: "idle" | "running" | "waiting_approval", runningTasks: number, pendingApprovals: number }`。
  - 摘要字段变化时同步更新 `window.__lremoteWorkspaceSummary` 并派发 `CustomEvent("lcode:remote-workspace-summary", { detail })`，供移动端宿主壳（如 LLink）即时展示当前工作区、分支、AI 执行态与待审批数，不建立第二套业务状态或额外轮询 RPC。
- **移动端返回手势委派（`window.__lremoteHandleBack`）**：
  - 按「打开的模态弹窗/菜单 → 移动端左右抽屉遮罩（`[data-workspace-drawer-backdrop="true"]`）→ 设置覆盖层（`tabStore.returnFromSettings()`）→ 自动化/插件商店二级主视图（顶部返回按钮）」优先级逐层收起当前页内临时视图；成功消费时返回 `true`，已处于会话根视图时返回 `false`，避免宿主系统返回手势直接误退会话。
- **客户端自定义设备名透传**：
  - `buildPairingSocketUrl` 读取宿主注入的可选 `window.__lremoteClientDeviceName`（非空且截断至 64 字符），附加 `&deviceName=` 至 `/ws/pair`，配合 Worker 清洗后在桌面端待确认卡片上直接展示用户设定的手机名称。

```mermaid
sequenceDiagram
  participant C as 手机浏览器 / LLink
  participant W as Worker Room DO
  participant M as Desktop Main
  participant UI as 设置页三标签 & 侧栏
  C->>W: /ws/pair (UA 识别 clientKind)
  W->>M: pairing.requested { deviceName, clientKind }
  M-->>UI: 实时推送待审批
  UI->>M: 允许并可自定义 deviceName
  M->>W: pairing.accept { requestId, deviceName }
  W-->>C: pairing.accepted
  C->>W: /ws (同 deviceId 重连可抢占旧半开连接)
  W-->>C: bridge.open { desktopName, deviceName }
  W->>M: bridge.open { deviceId, connected: true, clientKind }
  M-->>UI: 实时推送在线设备与全量 devices 投影
  UI->>M: renameDevice / disconnectDevice(4009) / revokeDevice(4007)
  M->>W: device.rename / bridge.close(4009) / device.revoke
```

## 复用现有构件对照

| 现有构件                                                | 位置                                                             | 在本方案中的角色                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| 一次性 capability 防重放(30s TTL、consume-once)         | `packages/server/src/hostCapability.ts`                          | Worker DO 同构实现配对 token                     |
| `/ws`(恒 web-remote-replayable)与 `/ws/host` 双路径语义 | `packages/server/src/http.ts:322-343`                            | 协议语义参照;手机按 replayable 档位接入          |
| v4 连接作用域 clientMode/档位权威面                     | `packages/services/src/lcode-agent/lcodeAgentConnectionScope.ts` | 手机连接的可信档位判定,不新增路径                |
| `attachRemoteWorkspaceSessionHost`(无调用方)            | `packages/desktop/src/desktopRemoteSessions.ts:832`              | 手机 attachment 的生产入口                       |
| web-remote-replayable 客户端                            | `packages/web`                                                   | 移动端镜像 UI(完整客户端构建产物,由 Worker 托管) |
| 凭据集中管理                                            | `packages/ui/src/root/remoteWorkspaceHistory.ts`                 | 接入 Key/设备凭据的保存与删除                    |

## 验收

- 桌面处于 NAT 后(仅出站 443)时,手机在异地扫码或打开复制链接 → 完成双方授权 → 可查看当前工作区任务、发送输入、看到流式输出。
- 手机端配对接管后的整个启动解析期间(鉴权/provider/会话恢复未完成时)不得出现整页黑屏或空壳;应显示启动 loading,直至 welcome 或工作区内容就绪。
- 一次性 capability:同一 token 第二次使用被拒;过期被拒;连续失败达阈值房间作废;未授权设备无法获得任何会话数据。
- 桌面「停止」或吊销某设备后,该设备现有连接立即断开且凭据失效;再次连接需重新走双方授权。
- 手机断网后重连(同设备凭据):web-remote-replayable 恢复,已结算事实不丢、可 replay 补齐。
- 设置禁用后,桌面立即断开出站连接且不再重连;主开关关闭时不产生任何出站请求。
- Worker 不持久化任务队列、快照、消息内容；关闭房间清除临时连接状态，已授权稳定房间只保留 host 身份哈希绑定，legacy/未授权孤儿继续完整清理。
- 中英文、桌面窄窗口与手机窄屏均可用;扫码与复制链接两条路径等价。
- 桌面端设置侧栏「基础设置」组显示「远程控制」;侧栏 footer 也保留远程控制快捷入口,点击向上弹出「移动端远程控制」配对弹框(二维码/复制链接/停止/刷新在弹框内完成);两处入口读写同一配置与配对状态。Web/手机视图无此入口,直达意图不得把分区解析回退成 general。
- footer 弹框关闭时，Main 的等待、已连接、重连和停止状态能更新按钮图标及无障碍名称。打开弹框应立即显示同一个状态；设置中禁用与重新启用后刷新按钮状态。
- footer 配对弹框处于“状态未知”时点击「开启等待」只显示一个可交互的二次确认框；背景 Popover 被遮罩压低，确认框内容位于遮罩之上。点击取消后回到原配对弹框且不调用开始命令；点击确认只调用一次开始命令，关闭后不残留灰色遮罩。
- 全新安装或旧配置中 Worker 地址为空时,设置页与 Main 回读均为 `https://code.lemon.vin`;不填写接入 Key 可启用、测试并连接官方托管服务。默认域名下 Key 输入不得禁用，粘贴并保存后，测试连接与开启等待必须携带该 Key；自建 Worker 未配置 Key 时继续 fail-closed。
- 安装包、Actions 产物和仓库扫描不得包含官方托管服务共享 Key;已披露的旧 Key 必须在 Worker 侧轮换或删除。
- 同时创建多个随机 roomId 时路由到不同 DO;同房间第二个不同 hostToken 的 host 升级被拒,不得替换原 host。官方托管 host 注册超过安装/网络限额返回 429,限速 binding 缺失返回 503。
- 同一 Desktop Main 的两个窗口并发开启时只创建最后一个房间,前一个请求明确返回 superseded;停止/退出期间尚未完成的 start 不得随后复活连接。
- `cfworker-remote` push 到 GitHub 后,Workers Builds 自动部署,无需本地 wrangler。

## 开放问题(实现前需对齐)

1. 手机 attachment 的 scope 语义:**已定**——新配对以 `scope:{kind:"local"}` 第二 attachment 挂到窗口 Host(`attachLocalWorkspaceSessionHost`,注册表按 attachmentId 键控、与 Renderer 共存)，SSH/WSL/Docker 项目通过窗口目录及 scoped RPC 复用已有远端连接。旧 `kind:"remote"` 三元组入口和严格校验保留兼容；当前窗口目录、路由与恢复规则见 [远控窗口项目、工作树与分组](./remote-control-workspace-catalog.md)。
2. 移动端 SPA 载体:已定——采用 `packages/web` 完整构建产物做镜像 UI,不做裁剪版。
3. Cloudflare 套餐容量与成本:房间模型可水平扩展,但上线前仍需按并发 WebSocket、DO 请求/存储和真实帧量压测并设置费用告警;限速只用于滥用防护,不替代容量规划。
4. RPC PersistentProtocol 可靠层(已实现未接线)是否在本项目 v2 接入隧道两端,替换纯透传的 SocketProtocol 语义。
5. 端到端加密是否排期(v1 不做,Worker 可见帧内容需在设置页隐私说明中如实标注)。
6. 大规模公共服务的账号级配额与滥用追责:安装 ID 不是身份凭据,Cloudflare Rate Limiting binding 也是边缘节点内的宽松、最终一致保护。若要按用户计费、封禁或保证硬配额,需由可信账号服务签发短期、限定 roomId/安装 ID 的 host admission token,并增加 Analytics Engine/费用告警；不得重新引入客户端共享 Key。

## 手机布局关联规范（2026-09-30）

[手机远控布局与输入可达性](./mobile-remote-layout.md) 定义 Web `<768px` 首屏单列、左右面板的唯一显隐所有者与跨断点保活、抽屉焦点/关闭顺序，以及设置列与动态高度、单行工具条终态、editable 安全字号、长浮层滚动和无 hover 消息动作的验收。该修复只改变客户端 presentation/局部显隐/焦点，不以缩减功能替代手机适配，不改变本规范的权限镜像、workspace 身份隔离、Host/Runtime/owner-lease、鉴权或 desktop-continuous/web-remote-replayable 边界。浏览器 fixture、真机和软键盘验证须分别报告，未执行不得写成通过。
