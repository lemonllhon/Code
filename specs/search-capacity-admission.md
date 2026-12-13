# 并行搜索的资源准入

2026-11-11 本机会话日志确认：同一批 2 个 Glob 和 2 个 Grep 中，前两个搜索约 120 ms 即完成，但两个 Grep 在 15–29 ms 内因容量为 2 被拒绝；另一批 3 个 Glob 的第三个也立即失败。原因是工具调度允许并行只读调用，而适配器以进程级 activeSearches 计数立即拒绝正常短暂竞争。

## 规则与边界

- 按用户要求增加实际并发：搜索适配器继续唯一拥有进程级搜索执行名额，原生 rg 和隔离 Worker 共用最多 4 个活动名额（原为 2）；多个 adapter、会话、路径都不能绕过上限。每个活动搜索仍须取得原 runtimeMemoryBudget lease，不能绕过内存压力拒绝。
- 按用户要求提高搜索 Worker 堆档：常规机器 192 → 384 MiB，小于等于 2 GiB 的受限机器 96 → 192 MiB。仍完整预留堆加既有 128 MiB 执行开销（分别 512 / 320 MiB）；四个常规搜索总预留 2 GiB。显式更小堆、系统/cgroup 余量、总预留检查继续生效；Agent、辅助 Agent、REPL 档位不变。
- 短暂竞争在同一资源入口 FIFO 等待；最多保留 32 个等待者，超出才返回明确容量错误。这里仅排队已接受工具的资源申请，不拥有业务输入、任务队列或重试循环，不新增协议或持久化。
- 等待期间不创建 Worker、子进程或内存 lease。取消立即移除等待者；已发放名额仅在实际执行单元结束/终止完成后释放，释放幂等，异常仍沿原错误通道返回。
- 从搜索进入资源入口起共享原 25 秒总预算，等待、内存准入、原生执行与 Worker fallback 不重置预算。等待耗尽返回原 timeout/incomplete 结果，不能误报完整空搜索。取消优先于 timeout；真正的错误、系统内存压力仍明确失败，不自动重试或回退到主线程。
- 保留 Grep/Glob 参数、权限与路径策略、workspace identity、owner/lease、输出字节及候选限制；Desktop continuous 和手机 replayable 复用同一原工具结果。缩小目录依旧用于超时或候选超限，不再作为解决内部并发竞争的必要条件。

```mermaid
sequenceDiagram
  participant T as 已授权 Grep / Glob
  participant A as 搜索资源 owner
  participant M as 原内存预算 owner
  participant W as 原生 rg / 隔离 Worker
  T->>A: 申请名额（signal + 剩余预算）
  alt 已有 4 个活动搜索
    A->>A: 有界 FIFO 等待；取消/超时移除
  end
  A-->>T: 发放唯一 lease
  T->>M: 内存准入
  T->>W: 同一总预算内执行一次
  W-->>T: 完成 / 终止完成 / 故障
  T->>M: 释放原内存 lease
  T->>A: 幂等释放，唤醒下一等待者
  T-->>T: 原 executor 闭合唯一结果
```

## 验收

1. 同时 2 Glob + 2 Grep、3 Glob 可全部同时执行；超过 4 个的混合批次均最终执行一次且结果正确，实际活动搜索不超过 4；不因短暂竞争返回容量错误。
2. 等待中的取消不创建执行单元；取消/超时移除的申请不能复活。运行中的取消必须等待真实 termination，之后名额可重用；错误和同步创建失败均释放名额。
3. FIFO 不被后来请求抢占；等待队列有界。等待超时使用原 incomplete 语义；执行预算扣除等待时间，fallback 不重置预算，原内存拒绝不被当作可重试容量冲突。
4. 使用真实文件系统适配器、Grep/Glob executor 和隔离 Worker 验证两种交付语义；保留输出限制、异常 payload、原生 rg 以及取消回归。执行根/CLI 类型检查、lint、格式及架构检查，记录未覆盖的实机范围。

## 验证记录（2026-11-11）

- Node 24.21.0 / pnpm 10.34.6 下 61 项回归通过：FIFO/有界等待、取消与真实终止屏障、总 deadline、真实文件搜索、Worker OOM 隔离、内存账目、cgroup 探测和 ProcessManager 进程整树退出。新增真实 executor 的两种 delivery 测试分别执行 4、6 个混合搜索，所有调用各闭合一次。
- 上述两个 delivery 测试另用本机原生 rg 再执行，2 项通过；因此原生进程与隔离 Worker 两条路径均验证，无真实用户搜索或历史业务重放。
- 根 typecheck、lint、fmt:check 通过；CLI typecheck 27 个任务、lint 14 个任务通过。CLI 保留原 registry spread 和 background compact 测试两条警告，以及 Turbo lockfile workspace 提示；本次没有新 lint 警告。
- 修改的 CLI 文件按子仓库 oxfmt 配置检查通过；changed 架构检查 baseline 0 / new 0，verify:pre-push 通过（含 7 项构建输入回归）。发行检查保留 19 项既有物料缺口，不算本次修复。
- 内存动态结算的产品规则和离线夹具结果见 [内存规格](adaptive-runtime-memory.md)。进程与文件系统实测位于 Windows；macOS/Linux 的内存/路径场景使用现有注入夹具，不冒充实机测试。未替换运行中的 Agent、安装包或远端制品，未修改原会话数据库。

## 子路径 I/O 失败

Grep 的 VFS 与 rg 路径按分页前的实际命中判断。部分路径不可读且已有命中时保留匹配，标记 `partial_io` 并隐藏全局总数。无命中且读取失败时返回错误。候选预算优先，合法过滤和完整零命中不作错误处理。见[决策表与缓存验收](upstream-absorption-2026-12-12-deepseek-execd.md)。

## 超长单行 IPC 字节裁剪（2026-12-13）

`lcode-execd` VFS `Grep` 在 `content` 模式下组装 `VfsGrepEntry` 时，对 UTF-16 长度超过 `500` 的超长单行直接围绕首个匹配点做 UTF-8 字符边界安全裁剪，重映射 `submatches` 偏移并置 `line_truncated: true`；TS 适配器识别 `lineTruncated === true` 时不再调用 `boundRipgrepLineText` 二次偏移，同时兼容未返回该字段的旧远端 daemon。
