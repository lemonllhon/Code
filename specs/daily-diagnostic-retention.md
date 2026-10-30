# 诊断文件仅保留当天

## 产品规则与当前问题

桌面主日志原来仅在启动时保留 14 天，CLI 日志延迟一分钟清理并保留 7 天；model-I/O 按文件数/容量清理，crash archive 按数量/容量清理，均不能满足仅保留当天的要求。

- 日期以运行进程所在机器的本地自然日为准，使用日历零点，兼容夏令时。第一次写盘（包括跨天后的第一次）必须先完成旧文件清理；同一天重启保留当天已有日志。
- 已知按日命名的主日志、CLI 日志以文件名日期为准，避免旧文件复制/触碰后逃过清理；无日期的诊断文件按 mtime 判断。未来日期保守保留，避免系统时钟回拨误删。
- 桌面覆盖当前 dataBaseDir 下 logs、crash/archive、dev/stdio-traffic、acp-traffic-proxy、acp-stream-diagnostics、perf，以及 home 下 cli/log、cli/debug、cli/rollout、logs、computer-use/run 中明确的诊断文件。Crashpad live 是活动现场，仍由 Crashpad 管理，不删除数据库、锁、settings 或活跃 dump。
- macOS 额外处理用户 Library/Logs/DiagnosticReports（含 Retired）内文件名严格匹配 LCode / LCode Preview 主进程或 Helper 的旧 .ips / .crash / .hang 报告。不处理通用 node/Electron 报告、其他应用或系统级目录，不提权。系统日志不由应用生成，无法保证系统之后不再创建旧事件报告。
- model-I/O 当前会话跨天时先删除旧文件，再从新 baseline 写入，不能把昨天正文继续 append 到今天；全量模式仅改变当天内容/容量策略，不豁免日期保留。永久删除与写入共用同一个目录写入队列。
- 保留现有当天 crash 数量/字节上限、日志脱敏和生产 debug 门控；原 crash bootstrap 的同步归档在 ARMS 扫描之前完成，不能用延时替代该顺序。当日启动恢复只归档当天 dump，旧归档清理由异步诊断清理入口负责。
- 不扫描整个 home、工作区、会话存储或临时附件；不按“无关紧要”猜测删除缓存、凭据、配置、工具输出、数据库、用户导出或备份。computer-use/run 仅匹配 .exit.log，不触碰 .tokens/socket。

## 所有者、接口与失败语义

`@lcode/shared/node` 提供异步、有范围限制的文件清理和每日写入队列。各既有写盘边界仍拥有其目录与状态：Desktop Main logger 拥有桌面诊断清理，CLI LoggerFactory 拥有 CLI 日志队列，model-I/O writer 拥有目录队列和 compaction state。Renderer/Host 服务日志仍通过既有转发写主日志，不新增 UI 状态或 RPC。

`LoggerFactory.flush?(): Promise<void>` 是可选关闭屏障；Node factory 与 Main logger 提供实际排空，App/Protocol 的既有关闭流程等待它。内存和测试 logger 无需实现。Main 按日志根目录与 appConfigDir 隔离队列，切换 dataBaseDir 后新目录仍须执行首写清理。队列中的永久删除命令跨天仍须执行，只有旧日诊断写入可以丢弃。

清理只 unlink 普通文件，不递归删除目录，不跟随根目录或子目录符号链接；删除前重新核对文件身份和修改时间。目录不存在视为无事可做，权限/删除失败返回失败清单，不声称清理成功，也不阻断业务。日志写入改用异步文件 IO，并保持调用顺序；队列失败后仍能接纳后续写入。仅清理完成的日期才缓存成功，失败可在后续写入重试。异步入队的旧日写入若执行时已跨日则丢弃，不能复活旧日志。

```mermaid
sequenceDiagram
  participant Source as Renderer / Host / Agent
  participant Owner as 原日志写入 owner
  participant Queue as owner 的串行 IO 队列
  participant FS as 白名单诊断文件
  Source->>Owner: log / model-I/O record
  Owner->>Queue: 入队（调用日期）
  Queue->>Queue: 执行日期校验；过期条目丢弃
  alt 启动或日期变化
    Queue->>FS: 异步枚举并删除旧普通文件
    FS-->>Queue: 删除与失败清单
  end
  Queue->>FS: append 当日日志 / 新 model-I/O baseline
```

此队列仅串行化诊断 IO，不拥有会话、输入 admission、owner/lease 或远端恢复状态；desktop-continuous 与 web-remote-replayable 业务语义不变。远端 CLI 在远端机器本地日期下清理自身日志，不让手机清理桌面数据。

## 验收场景

1. 启动首条日志之前删除昨天与更早日志，保留当天已有内容；旧日期文件即使 mtime 是今天仍删除。
2. 长驻进程跨本地零点，首条新日志先清理旧文件；并发写入保持顺序，不通过等待定时器实现。
3. 无日期 model-I/O 文件跨天清空并重建 baseline，包括 full-retention 模式；永久删除与写入顺序一致。
4. 旧 crash dump/metadata、开发轨迹、性能文件和退出日志清理；当天文件、配置、凭据、其他文件保留。
5. macOS 主进程/Helper 的旧 ips 删除，当天、其他应用、通用 Electron/node 文件保留；非 macOS 不访问该目录。
6. 缺目录、非目录、权限失败、符号链接和重复清理不会扩大删除范围；单次 IO 失败后后续写入仍可执行。
7. Windows 真实临时目录验证，macOS/Linux 日期与路径分支通过模拟验证；未在对应系统实机运行的范围单独说明。

## 实际验证（2026-10-30）

- 修改前新增 model-I/O 用例在普通和全量模式均复现“昨天正文仍被 append”；crash bootstrap 用例复现昨天 dump 被重新归档。修改后均通过。
- 合并执行每日清理、Main 实际 logger、CLI logger、model-I/O、脱敏、模型 generate/stream 事件顺序、Protocol 关闭和 Main runtime 边界回归：59 项中 58 通过、0 失败、1 项原有 Chromium 可选用例跳过。覆盖同日追加、长驻跨天、年末换日、排队期间换日、dataBaseDir 切换、失败重试和永久删除顺序。
- `TZ=America/New_York` 下再次执行 `packages/shared/src/node/dailyDiagnosticRetention.test.ts`：6 项通过，验证夏令时日期的本地日历零点，不使用滚动 24 小时。
- 根 `pnpm typecheck` / `pnpm lint`、`pnpm --dir apps/lcode-cli typecheck` / `pnpm --dir apps/lcode-cli lint` 均通过。CLI lint 仍有两个既有 warning（core registry 的空 spread fallback、background compact 测试的 optional chaining）；Turbo 仍提示 workspace lockfile closure 信息不完整。初始 Volta shim 曾报告 Node 版本不匹配；最终显式使用 Node 24.21.0 / pnpm 10.34.6 入口核对，CLI typecheck 为 27 个任务缓存命中通过。
- 修改文件的根/CLI oxfmt 检查与 `git diff --check` 通过；架构检查 violations / baseline / new 均为 0。变更归既有 shared、desktop、lcode-cli 模块，生产源码 +458 / -403，净增 55 行，无新增业务状态所有者。
- `node scripts/check-workspace-freshness.mjs` 因远端连接失败未能完成 fetch，未把基线新鲜度写成通过。保留与本任务无关的本地改动。
- 本轮为 Windows 实际文件 IO 测试；macOS 报告筛选及 Linux 路径分支为模拟测试，未做 macOS/Linux 实机或安装包验证。没有运行生产目录的一次性删除，也未替换正在运行的安装包；重新构建并运行后才使用新策略。
