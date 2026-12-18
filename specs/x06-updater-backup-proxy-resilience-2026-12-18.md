# X06：Updater 龟速链路探测切换、备份管理独立代理覆盖与 Windows 动态系统代理刷新

## 1. 背景与范围

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`X06`**（吸收 Magpie `534b28cd0`、`aed2df927` 与 plugins `winfetch@0.1.0`）。
- **核心约束**：
  1. Updater 切换镜像期间必须严格保持 Range 下载进度单调不回退，并在落盘前通过完整文件长度与 SHA-512 校验。
  2. 备份管理独立代理覆盖仅保存在本机 `backup-lifecycle.json`，不进入加密备份归档或日志，支持「跟随全局 / 直连（绕过全局代理）/ 自定义代理」三种模式。
  3. Windows 动态系统代理按短 TTL 实时读取注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`，绝不固化进程启动快照，且默认直连隔离语义不变（仅显式开启 `useSystemProxy` 时激活）。

## 2. 设计与落点

### 2.1 Updater 龟速链路探测切换

- `packages/desktop/src/main/updates/parallelRangeMirrorSwitch.ts`（新模块）：
  - `createRangeMirrorCoordinator` 维护主地址 + 可选 `fallbackUrls` 候选列表与滑动吞吐窗口（默认阈值 `100 KiB/s`、观测窗口 `15s`、探测块 `256 KiB`）。
  - 持续低于龟速阈值时，以 singleflight 方式对候选镜像发起 `Range: bytes=0-<probeEnd>` 探测并校验 HTTP `206` + `Content-Range`，丢弃探测样本字节；确认备用镜像吞吐更快时原子切换 `activeIndex`。
  - 单段瞬态失败时也可切换至下一候选镜像，借助 `fetchAndWriteSingleRangeWithRetry` 的 `tracker.rollbackAttempt(attemptBytes)` 保持单调进度，由同一 `tempPath` 拼装并最终执行全文件 `stat.size` + `computeFileSha512Base64` 校验。
- `verifiedUpdateArtifact.ts`、`parallelRangeIo.ts`、`parallelRangeDownloader.ts` 接入可选 `fallbackUrls` 与 coordinator。

### 2.2 备份管理独立代理覆盖

- `packages/services/src/domains/settings/backup/{contract.ts, domain/backupSchemas.ts, domain/backupRules.ts, adapters/backupStateStore.ts}`：
  - `BackupPolicy` 增加可选 `proxy?: BackupProxyPolicy`（`{ mode: "default" | "direct" | "custom"; httpProxy?: string }`），`mode === "custom"` 时校验合法 `http:` / `https:` / `socks*:` 代理地址。
- `packages/services/src/domains/workspace-git/git-backup/backupNetworkTransport.ts`（新模块）与 `gitBackupService.ts`：
  - 按次请求动态解析 `policy.proxy`：`default` 透传原全局 `options.fetch`，`direct` 强制直连绕过全局代理，`custom` 经独立 `createProviderNetworkTransport` 走备份专用代理，随 `dispose()` 回收连接。
- `packages/ui/src/features/settings/backup/BackupSharedControls.tsx` 与 `packages/ui/src/shared/i18n/locales/backupProxy.ts`：在备份共享设置卡片增加独立代理模式与地址输入。

### 2.3 Windows 动态系统代理刷新

- `packages/provider-node/src/windows-system-proxy.ts`（新模块）：
  - `parseWindowsInternetSettingsRegOutput` 解析 `ProxyEnable`、`ProxyServer`（支持统一地址与 `http=...;https=...` 分协议格式）、`ProxyOverride`（`;` 分隔通配符与 `<local>`）、`AutoConfigURL`。
  - `resolveWindowsSystemProxyForUrl` 按目标 URL 协议和绕过规则返回 `{ kind: "proxy", proxyUrl }` 或 `{ kind: "direct", noProxyMatched }`。
  - `readWindowsSystemProxy` 通过 `%SystemRoot%\System32\reg.exe query`（`windowsHide: true`、1.5s 超时、singleflight 去重、3s 短 TTL 缓存）动态刷新，绝不固化启动快照；提供 `invalidateWindowsSystemProxyCache()`。
- `packages/provider-node/src/network-transport.ts` & `network.ts`：`HostApiNetworkOptions` 新增可选 `useSystemProxy?: boolean`，在 Windows 且未显式指定 `httpProxy` 时实时查询系统代理，沿用既有 `dispatcherKey` 按 `proxyUrl` 自动隔离和回收连接池。

## 3. 验收场景

1. `parallelRangeMirrorSwitch.test.ts`：龟速主链自动触发 256 KiB Range 探测并切换至快速镜像、503 故障切换保持进度严格单调不回退，混合镜像拼装产物通过全量 SHA-512 校验。
2. `backupProxyOverride.test.ts`：校验 `default` / `direct` / `custom` 三态代理策略校验与持久化，以及 `direct` 绕过全局代理、`custom` 路由到备份专用环回代理服务器。
3. `windows-system-proxy.test.ts`：验证 `reg.exe` 输出解析（含分协议与 `<local>` 绕过）以及运行期系统代理变更超过短 TTL 后自动刷新为新代理地址（零重启）。
4. 全仓 `architecture:check --changed`、`pnpm lint`、`licenses.mjs check`、`pnpm typecheck` 与 `verify-release-inputs.mjs --source=index` 通过。
