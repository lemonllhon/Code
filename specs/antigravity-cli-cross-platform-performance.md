# Antigravity CLI 全平台（Windows / macOS / Linux）响应与性能治理

## 背景与目标

针对 `antigravity-cli` 在 Windows 上的鼠标转圈（`IDC_APPSTARTING`）与高卡顿，以及 macOS / Linux 上的高频钥匙环 IPC、后台多余重进程树预热、冷态临时文件抖动与额度重复 CLI 探针问题，在保持原安全边界（账号漂移即时拒绝、无解锁弹窗、固定依赖诊断、vendor 原字节哈希不变）的前提下，完成全平台系统性修复与优化。

## 产品规则、状态所有者与不变量

1. **所有权边界不变**：
   - `agy` 仍独占本机凭据写入与 ACP 会话；Host `ProviderAccounts` 独占连接、CAS、取消域、路由与空闲回收；`agy-cli` Worker adapter 独占桥接准备与只读身份校验。
   - 不新增持久化的账号/凭据副本、不新增独立任务队列、不新增桌面/手机差异状态（Desktop `desktop-continuous` 与 Mobile `web-remote-replayable` 沿用同一 Host 事件与投影）。
2. **全平台凭据与身份读取去重（Windows / macOS / Linux）**：
   - 单次 Worker RPC（以当次唯一 `operationSignal` 为作用域）内，同一 `(homeId, accountId)` 的 CLI 存在性检查与身份校验只执行一次，消除 `loader` + `fetch` 与 `loader` + `models` 的重复读取；跨 RPC 调用仍执行全新校验，确保账号切换或登出在下次请求派发前立即可见。
   - `signin.mjs` 构建副本在默认生产执行路径下：对同一 `(platform, home)` 的并发在途原始读取做单飞合并（零过期窗口）；`storedEmail()` 成功读取后同步反哺 `storedSignIn()` 的既有 30 秒登录态缓存（若观测到 `missing` / `unknown` 同步更新缓存，避免陈旧 `present`），消除紧随其后的 `storedSignIn()` / `storedSignInNow()` 二次拉起系统凭据进程。显式传入自定义 `exec` 的单测路径保持直读语义。
   - `findCli()` 缓存最近验证通过的可执行路径与搜索环境键，优先做单路径异步可访问校验，失效或环境变动时回退全量候选扫描。
3. **Windows 鼠标转圈消除、快速凭据读取与持久化桥接缓存**：
   - **消除 `IDC_APPSTARTING` 鼠标转圈**：`nc.exe`（`/target:winexe`，防止 `agy` 拉起时闪黑框）在入口第一时间调用 `user32.dll!PeekMessageW(..., PM_NOREMOVE)` 立即清除自身 AppStarting 光标反馈；启动 `LCODE_AGY_MCP_NODE`（桌面端为 GUI 子系统的 `LCode.exe`）改用 `kernel32.dll!CreateProcessW` 并传 `STARTF_FORCEOFFFEEDBACK | STARTF_USESTDHANDLES` 与 `CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT`，直接继承 stdio 句柄（消除双管道拷贝线程），强制在子进程环境块设置 `ELECTRON_RUN_AS_NODE=1`，并尽力绑定 Win32 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）防止孤儿进程残留。
   - **消除 `powershell.exe` + `Add-Type` + `csc.exe` 凭据读取风暴**：Windows 默认主账号（`home === null`）在生产路径优先使用按源码内容哈希持久化缓存的轻量控制台辅助程序 `cred-read.exe`（`/target:exe`，通过 `execFile(..., { windowsHide: true })` 启动，无黑框、无鼠标转圈、直接 `advapi32.dll!CredReadW`，不经过 PowerShell 或运行时编译）；与 `nc.exe` 存放在独立缓存目录以免污染 `agy` 的 `PATH`。若辅助程序编译或运行不可用，自动透明降级至原 PowerShell 脚本，不改变既有错误或降级语义。
   - **持久化内容哈希缓存与按需准备**：生产模式下 `nc.exe`、`cred-read.exe` 与 `mcp-server.mjs` 按内容哈希缓存在用户本地缓存目录中跨 Worker/重启复用（原子临时文件 + `rename` 防并发竞争，编译后删除 `.cs` 源码）；仅在授权准备与实际 ACP 推理启动时构建 MCP 桥接，`methods()`、`models`/`modelCatalog` 与 `quota` 不触发 `csc.exe` 编译与无用临时目录写删。夹具模式（`agyDirectory`）仍严格隔离在夹具目录内，并在 `dispose()` 时完全清理。
   - 传递 `LCODE_AGY_MCP_NODE` / `LCODE_AGY_MCP_SERVER` 时直接写入 `agy acp` 子进程 `env`，避免多 Worker 线程并发覆写共享 `process.env`。
4. **Linux 专属优化**：
   - [agy-linux-signin.mjs](../packages/provider-node/src/provider-auth/plugins/agy-linux-signin.mjs) 在默认生产 IO 下对静态宿主机/容器/WSL 标记（`/.dockerenv`、`/run/.containerenv`、`/proc/sys/kernel/osrelease`）做进程级单次缓存，动态环境变量（`DBUS_SESSION_BUS_ADDRESS`、`SSH_*`、`WSL_*`、`container`）仍每次实时读取；自定义 `io` 测试不缓存。
   - 保持无 `--unlock`、精确 `service=gemini`/`username=antigravity`、绝不从锁定钥匙环降级读旧文件以及固定 `OAUTH_AGY_KEYRING_REQUIRED` 诊断不变。
5. **macOS 与全平台进程/额度优化**：
   - 默认关闭后台 `warmSpare` 备用 `agy acp` 预热进程（改为仅当 `AGY_BRIDGE_SPARE` 显式设为 `1|true|on|yes|enabled` 时开启），消除单会话后台额外常驻 1–2 套 `agy acp` + `nc`/`LCode Helper`（`ELECTRON_RUN_AS_NODE=1`）重进程树带来的内存与 CPU 抖动；不改动活跃会话的 `pool` 复用与 `parked` 恢复逻辑。
   - `usage.mjs` 按 `(agyPath, mtimeMs, size)` 缓存成功的 `agy --version` 检查结果（失败/超时不缓存，二进制更新自动失效）；后台自动刷新（`!printOnly`）只要本地已有 `present` 凭据即默认启用 `direct === true` 走纯 HTTP `readQuotaDirect()`（命中版本缓存后跳过临时目录与子进程启动，遇到 401 自动内存续期重试一次），且瞬态非认证失败统一交由 Host `ProviderAccountQuotas` 退避而不叠加 `usage.mjs` 的 `held` 暗锁。`printOnly === true` 的手动查询继续走 `agy -p /usage`（默认/上限超时放宽至 `20s`/`25s`），取消信号与厂商拒绝分类保持原语义。

## 事件顺序与所有者示意

```mermaid
sequenceDiagram
  participant Host as Host ProviderAccounts / Runner
  participant Worker as agy-cli Worker Adapter
  participant Cred as 凭据读取 (Win cred-read / macOS security / Linux secret-tool / File)
  participant Bridge as 持久化内容哈希缓存 (mcp-server / Win nc.exe)
  participant ACP as agy acp + MCP Node

  Host->>Worker: 单次 RPC (唯一 operationSignal)
  Worker->>Worker: 按 operationSignal 去重 (loader + fetch / models 共享 1 次校验)
  Worker->>Cred: 单飞只读身份 (Windows 优先 cred-read.exe；Linux 缓存静态容器标记)
  Cred-->>Worker: 校验 accountId，并同步更新 storedSignIn 缓存
  alt methods / models / quota
    Worker-->>Host: 直接执行只读查询（不编译/不创建 MCP 桥接；usage 复用 --version 缓存）
  else authorize / fetch (ACP)
    Worker->>Bridge: 命中内容哈希缓存（首次原子构建，0ms 复用）
    Worker->>ACP: 启动 agy acp（默认不预热 warmSpare，子进程 env 独立传递 MCP 路径）
    ACP->>Bridge: 启动 nc / nc.exe（Windows: PeekMessage + CreateProcessW FORCEOFFFEEDBACK + Job）
    Bridge-->>ACP: 显式 ELECTRON_RUN_AS_NODE=1 执行 mcp-server.mjs
    ACP-->>Host: 经原 Worker 返回流式结果或固定诊断
  end
```

## 验收场景

1. **Windows 真实桥接与无转圈回归**：
   - 编译并执行真实 `nc.exe`：验证源码包含 `PeekMessageW`、`STARTF_FORCEOFFFEEDBACK`、`CREATE_NO_WINDOW`、`CreateProcessW` 与 Job Object；验证无 `ELECTRON_RUN_AS_NODE` 环境下仍成功以 Node 模式完成中文/空格路径的 MCP `initialize`；验证父 `nc.exe` 被终止时子进程同步回收不残留孤儿进程；验证相同内容哈希二次准备直接复用缓存、不重复调用 `csc.exe`。
2. **Windows 快速凭据辅助程序回归**：
   - 编译并执行真实 `cred-read.exe`（针对临时测试靶标或真实接口探测）：验证无黑框、输出格式符合 `MISSING` / `OK <base64>` 协议、支持复用缓存、并在缺少编译器时优雅降级至原 PowerShell 路径（同时保留既有 `powershell.exe` 单测契约）。
3. **全平台去重与单飞合并回归（Windows / macOS / Linux 条件夹具）**：
   - 模拟一次 `fetch`（`loader` + `loaded.fetch` + `storedSignInNow`）与一次 `models`（`loader` + `provider.models` + `backgroundBlocked`）：断言 OS 凭据读取只发生 **1 次**；
   - 并发两个同账号读取只触发 **1 次** OS 凭据命令；
   - 跨两次独立 RPC 切换账号文件后，第二次 RPC 立即拒绝漂移账号；
   - `methods()`、`models`/`modelCatalog`、`quota` 不触发 `nc.exe` 构建；
   - Linux 默认生产 `io` 多次调用时静态容器/内核标记只探测一次；自定义 `io` 测试每次生效。
4. **全平台 `warmSpare` 默认关闭与 `usage` 版本缓存回归**：
   - 默认环境下 `sparesOn()` 为 `false`，显式 `AGY_BRIDGE_SPARE=1` 时开启；
   - 真实 `agy-cli-worker.test.ts` 中单个会话不额外生成后台备用 `agy acp` 进程；
   - `fetchUsage` 连续调用同一二进制时 `--version` 仅执行一次，且 `direct: true` 命中缓存后不创建 `magpie-agy-usage-*` 临时目录。
5. **构建与全量质量门禁**：
   - 重建 `worker-source.ts`，通过 `pnpm test:provider-routing`、`scripts/desktop-agent-sync.test.mjs`、`pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed`。
   - 本机为 Windows：真实 Windows `nc.exe` / `cred-read.exe` / Worker 集成在真机实测；macOS 与 Linux 路径通过跨平台单元与条件夹具验证，并在报告中如实区分真机与夹具验证范围。

## 验证记录（2026-12-04）

- `node scripts/build-auth-plugin-worker.mjs`：已重建 `worker-source.ts`（3,066,334 bytes），vendor 原字节 SHA-256 校验全部通过。
- `agy-cli-efficiency.test.mjs`：10/10 通过（含 Windows 真机编译与复用 `nc.exe`、Job Object 回收子进程、Windows 真机编译与复用 `cred-read.exe`、`signin.mjs` 并发单飞合并与 `storedSignIn` 反哺、Linux 静态探针短路与单飞、`warmSpare` 默认关闭、`usage.mjs` `--version` 缓存与 `direct` 免临时目录）。
- `pnpm test:provider-routing`：timing 46/46 通过，functional 2009/2009 通过、0 失败、1 跳过（Windows 宿主跳过 POSIX 原生 shell 执行用例）。
- `node --test scripts/desktop-agent-sync.test.mjs`：8/8 通过。
- `pnpm typecheck`：全仓通过（exit 0，含嵌套 `apps/lcode-cli` 27 个任务）。
- `pnpm --filter @lcode/provider-node lint` 与改动文件 `oxlint`：0 warnings / 0 errors；根 `pnpm lint` 的 26 个报错均为既有无关文件（本地未追踪构建产物 `packages/desktop/.iced-host/*` 与已有改动 `packages/web/test/conversation-reading-preview.test.mjs`）。
- `oxfmt --check`（本次全部 11 个文件）通过；`pnpm architecture:check --changed`：0 violations / 0 baseline / 0 new。
- 环境边界说明：当前宿主为 Windows，未在真机 macOS Keychain（`/usr/bin/security`）或真机 Linux Secret Service（`secret-tool`）环境下实测，相关逻辑已通过跨平台单元与条件夹具验证。
