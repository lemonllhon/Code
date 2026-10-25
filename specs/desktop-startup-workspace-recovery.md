# 桌面启动工作目录恢复

## 更新退出不误报数据库准备失败（2026-10-25）

已确认触发路径：应用启动成功并运行一段时间后，点击已下载更新的“重启以更新”。Main 的 `prepareAppQuit(update-install)` 先标记并 Dispose Host，再进入安装器；旧 relay 对所有 Host exit 都合成 `transport_closed`，使仍存活的旧窗口回到“无法完成启动准备”。页面用失败时刻减最初 startedAt，因而可把数小时运行时间显示为启动耗时。提供的 Agent 日志已有 session 库 ready，无证据证明数据库迁移执行了数小时或损坏。

- 唯一退出意图仍由既有 `disposeHostProcess` 的精确 child 集合持有；relay 只通过依赖注入查询，不新增全局更新/退出标志，不依据 exit code=0、曾 ready、耗时或错误文本猜测。
- 主动 Dispose 开始后，relay 不再转发该 child 的迟到准备状态或重放快照；预期 exit 解除监听和 startup port 关联，不合成数据库失败，不伪造新的 ready，也不调用重试/新建 Host。
- 未被 Main 标记 Dispose 的退出，包括 ready 后退出及 exit code=0，继续沿原 `transport_closed`、同代端口准入与有界恢复。取消更新尚未进入 Dispose 时不抑制真实退出。
- 意图按 child 隔离；新 Host/新启动代不继承旧 Host 的退出意图，真实新版本启动失败照常显示。窗口、active client、owner/lease、桌面 continuous/手机 replayable 的边界不改。
- 不修改更新下载、安装前退出屏障、资源锁清理、安装器交接、数据库 schema/迁移账本或任何用户数据；本次不以缩短计时/忽略所有失败掩盖时序问题。

```mermaid
sequenceDiagram
  participant U as 用户 / updater
  participant M as 原 Main 退出所有者
  participant H as 精确窗口 Host
  participant R as 准备状态 relay
  participant W as 旧 Renderer
  U->>M: 已下载更新，重启以更新
  M->>M: 原 markForceQuit + 标记 child 正在 Dispose
  M->>H: Dispose（原退出屏障）
  H-->>R: 迟到状态 / exit
  R->>M: 查询该 child 的原退出意图
  R->>R: 解除旧监听和 port 关联，无合成失败
  M-->>U: 完成退出屏障，沿原安装器交接
  Note over R,W: 非预期 exit 仍发布 transport_closed；新代独立验证 ready
```

验收：准备前/准备中/ready 后主动退出、非零强杀、迟到状态和快照、未知退出码 0/5、取消尚未 Dispose、新旧 child 隔离；真实 Electron Host 崩溃仍重建一代，模拟更新屏障的主动退出不发 failed、不重建 Host、不重放业务输入。

### 验证记录

- 18/18 测试通过：relay 的预期/非预期退出、同代端口准入、窗口/Host 恢复、预热名单、更新进度/缓存与安装前屏障；准备失败时不交接安装器。
- Windows 上实际运行 Electron 41.10.7 + UtilityProcess：先制造非预期 exit 5，旧错误仍可见，恰好恢复一代 Host 和草稿；再模拟已确认更新退出，主动关闭真实 child，无新增 failed、无重建及业务输入重放。
- 根 `pnpm typecheck`、`pnpm lint`、changed 架构与本次文件格式检查通过，架构 baseline 0/new 0。Main 查询既有 child disposal owner，不新增持久状态、迁移或退出预算。
- 未执行真实安装器或操作用户数据库/安装目录；macOS 安装交接为既有受控 fixture，非原生实机验收。生效需重新构建完整桌面安装包；升级到修复版的那次关闭仍由旧 Main 执行，旧进程可能保留原提示，新进程启动后才使用修复。

## 问题与产品规则

删除 app 管理的 `.lcode/workspace/default` 后，已有项目/远程标签恢复可能跳过默认对话目录创建。尤其上次激活远程标签、其后有本地对话标签时，Main 会选择已删除的对话目录预热，Host 的备用 cwd 又指向同一目录。CLI 在存储握手前因 `--cwd` 不可访问退出，最终只显示 `preparing_session_storage / transport_closed`。

- 每次创建主窗口前，Main 的唯一启动 workspace 解析入口必须异步、幂等地确保当前数据根下的默认对话目录存在；已有本地项目、远程标签、首次启动、显式打开项目都经过这一步。
- 只创建 app 管理的对话目录，不恢复用户删除的项目，不改持久 workspace identity、路径、标签顺序、激活索引或历史会话。
- 显式打开项目仍优先于持久恢复。启动只预热当前可见且目录有效的本地工作区一个 Agent；最近项目和隐藏标签不补位。远程 active、失效本地目录均明确不预热。显式打开后目录失效仍保留原路径，只标记不可用，不重建项目。
- InitLocal 的 `agentWarmupTargets` 上限为 1；空数组明确不预热，缺失字段才兼容回退到原 workspacePath（保留 workspaceIdentity）。Host 实际接收入口执行 shared schema 校验；目录/数据库准备与预热名单独立。
- 同路径已有文件、无权限等真实 IO 错误直接向启动调用方传播；不删除占用文件，不切换另一数据根，不用延迟重试掩盖问题。

## 所有者、接口与事件顺序

Main `resolveStartupWindowBootstrap` 拥有 app 管理工作目录的初始化副作用，接收 `settingsFile`、`conversationWorkspaceDir` 及可选的已验证 `explicitBootstrap`。Main 的显式请求解析仍负责确认与路径校验，最终统一调用此入口。Host 沿用既有数据库准备协调器；CLI 沿用会话库的唯一持久 owner，无新增协议、状态、数据库迁移或队列。

```mermaid
sequenceDiagram
    participant M as Main 启动 workspace 解析
    participant F as app 管理的对话目录
    participant H as window-scoped Local Host
    participant C as CLI 存储 Worker
    M->>F: await mkdir(recursive)
    F-->>M: 目录可用于 cwd
    M->>M: 显式 bootstrap 或持久标签解析
    M->>H: 创建窗口并发送已有 InitLocal
    H->>H: 准备 tasks-index
    H->>C: 既有 cwd 选择与会话库准备
    C-->>H: storagePath → acknowledgement → storagePrepared
```

初始化按每次窗口创建执行，`mkdir(recursive)` 为幂等边界，不缓存目录永远存在的事实。手机仍连接桌面已有 attachment，不额外创建 Host 或 Agent；desktop-continuous 与 web-remote-replayable 的交付语义不变。

## 验收场景

1. 已有有效本地项目且默认对话目录被删：目录恢复，项目预热目标不变。
2. 上次激活远程标签，后面有已删除目录的本地对话标签：恢复备用目录，返回空预热名单；不标记远程路径为本地不可用，不预热隐藏本地项目。
3. 只有远程标签：备用目录仍存在，本地不预热远程项目。
4. 用户本地项目被删：只创建对话备用目录，返回原不可用项目路径，不重建项目目录。
5. 显式打开项目及首次无标签启动：同一入口准备默认对话目录，分别保留显式项目/对话 bootstrap。
6. 多次解析保留目录内容；目录删除后再次解析可重新创建。
7. 目录位置被文件占用：启动解析失败，文件内容保持不变。
8. 多个最近项目与本地标签仍只预热可见的有效目录；失效可见目录不从最近项目补位。
9. Host 区分空数组和缺失字段；拒绝超过一个目标并关闭未接管的 transferred port。显式空名单仍能正常准备默认 cwd 和数据库。

回归入口：`node --import tsx --test packages/desktop/src/main/startupWorkspace.test.ts`。运行时核验应覆盖存储 Worker 使用缺失 cwd 的失败及恢复目录后的成功握手。

本地预热收缩追加覆盖 Main 的窗口 spawn/Host 崩溃重建：`packages/desktop/scripts/window-host-recovery.test.mjs` 验证空名单原样传递，配合 `src/host/startupWarmup.test.ts` 的真实消息 schema 与 Host 消费函数验证；不是只测一个纯名单解析器。

## 验证结果

- 修改前回归 8 项中 6 项失败，修改后 8 项全部通过；`pnpm typecheck`、`pnpm lint` 及本轮文件格式检查通过。
- 架构模块为既有 `desktop`，源码新增 15 行、删除 9 行，净增 6 行；架构检查 violations / baseline / new 均为 0。目录初始化仍由 Main 所有，Host/CLI 的存储及协议所有权不变。
- Windows 上使用已安装 CLI 存储 Worker 复现缺失默认 cwd 时的可访问性错误；通过修复后的启动解析恢复目录，再启动已安装桌面应用，日志确认数据库 `ready`、本地服务与 desktop-continuous attachment 就绪。源码自动恢复路径需新构建交付；未执行 macOS/Linux 桌面运行时验证。
