# 技能热更新（Skills Hot-Reload）

## 背景与根因

用户通过内置 `$skill-creator`、AI 文件/终端工具、外部编辑器或文件管理器新建、修改、删除 `SKILL.md` 后，无需重启客户端或重开会话即可在设置页、输入框 `/` 与 `$` 面板以及当前/预热/新建会话的下一轮推理中生效。

此前需要关闭并重开客户端才能加载新技能，由四处静态冻结叠加造成：

1. **会话运行时目录冻结**：`AgentRuntime.ensureContextInitialized` 仅在首轮或草稿预热首次打开 `/`、`$` 时扫描一次 `skillLoadOutcome`；之后 `getSkillCatalog()` 与后续轮次 `prepareTurnExecutionModel()` 均直接复用旧快照，导致活跃会话及已预热草稿（`prewarmSessionId`）都看不到新创建的技能。
2. **会话端口配置冻结**：`createAppSkillPort` 在创建 `LCodeApp` 时一次性固化 `config.json` 中的 `skills.roots`、`manualPaths` 与 `disabledPaths`，运行期新增路径或切换技能使用模式无法作用于驻留会话与子智能体。
3. **设置页缺少目录监听与跨窗口同步**：`SkillsSection`（含 `PluginsSection` 内 `forceMount` 页签）仅在挂载或切换工作区时拉取一次，无文件系统监听（含首次创建前 `.lcode/skills` 尚不存在的父目录监听）、窗口聚焦重验与跨窗口广播。
4. **对话引用面板缺少变更失效订阅**：`useSkills` 在面板打开驻留期间或跨窗格变更技能后不会接收技能变更通知。
5. **插件技能根快照冻结**：`createAppSkillPort` 的 `pluginOutcome.skillRoots` 来自应用启动时一次 `discoverNodePluginsSync`；而自定义命令（`custom-commands.ts`）与 CLI 技能列表（`skills.ts`）每次调用都重跑 `resolveLCodePlugins`。驻留 agent 进程存活期间安装或升级插件后，启动快照里的版本化缓存路径可能已失效或被新版本替换，出现「命令可见、技能缺失」的不对称：`/命令` 的 required-skill 解析报 `Skill not found`，而 `plugins list` 显示插件已安装且启用。

## 产品规则与边界

- **即时发现范围**：覆盖用户级（`~/.lcode/skills`、`~/.agents/skills`）、工作区及 worktree 祖先级（`<dir>/.lcode/skills`、`<dir>/.agents/skills`）、`config.json` 显式 `skills.roots` 以及当前已启用插件技能根；同时响应单技能模式覆盖（`auto | manual | disabled`）热变更。
- **活跃会话与预热草稿热更新**：
  - 打开 `/` 或 `$` 引用面板（或面板驻留期间收到技能变更信号）时，`skills/referenceCatalog` 对驻留 Session / 预热草稿调用 `runtime.getSkillCatalog()`，热读最新配置覆盖与磁盘技能目录并刷新 `runtime.skillLoadOutcome`。
  - 正式会话后续轮次在 `prepareTurnExecutionModel` 准备阶段热读最新 `skillLoadOutcome`，再执行 `rebuildContextPrefix`：当磁盘技能与模式未变化时，生成的系统提示词与 `Skills` 元消息字节完全一致，**零额外 KV-Cache 前缀失效**；当技能新增、修改、删除或切换模式时，下一轮立即按新目录注入并通过 `Skill` 工具加载最新正文。
  - `fork_context` 子代理继续严格锁定父会话当前轮次前缀，不在子代理内部独立改写上下文前缀。
  - 已注入到历史消息中的既往 `<skill_content>` 工具结果属于历史事实，不回溯撤回。
- **首次创建零目录监听**：当 `.lcode/skills` 或 `.agents/skills` 尚未创建时，Host `SkillsService.list()` 返回最近已存在父目录的非递归监听目标（`recursive: false`）；目录创建并落盘首个技能后，自动切换为技能根目录监听（Windows / macOS 使用 `recursive: true`，Linux 使用根目录 + 技能子目录有界非递归监听），所有句柄统一经 `IFileWatcherService` 与 attachment 资源作用域托管回收。
- **Desktop 与手机 Web 一致性**：不新增流、snapshot 或 queue 协议；`desktop-continuous` 与 `web-remote-replayable` 共用目标 Host 的 `SkillsService`、`IFileWatcherService` 与 CLI `skills/referenceCatalog`，Main 与 relay 不缓存技能业务状态。
- **插件技能根未命中重解析**：`SkillPort.loadSkill` 未命中时，用与 CLI 实时解析同一入口（`resolveLCodePlugins`，含 official 插件默认启用名单）重解析插件一次；根集合变化时经适配器缓存签名作废旧实例并重试一次，随后 `discoverSkills` 目录随之自愈。重解析失败或重试仍未命中时抛出原始错误。每次未命中至多重解析一次，不循环；端口只持有可替换的内存副本，不落盘、不新增第二事实源。hooks、MCP 与命令根的事件驱动全量刷新不在本条范围。

## 状态所有者与事件顺序

- **磁盘与配置事实所有者**：文件系统中的 `SKILL.md` 与目标 Host CLI `config.json`（由 `SkillsService` 串行写队列独占设置写入）。
- **会话目录与提示词投影所有者**：目标工作区 CLI 进程内的 `AgentRuntime`（按需在 `getSkillCatalog` 与每轮 `prepareTurnExecutionModel` 从 `SkillPort` 热读，不维护第二份持久化缓存）。
- **UI 投影与跨窗口协调**：`SkillsSection` 与 `useSkills` 只持有服务端返回投影；同窗口与跨窗口通过 `BroadcastService`（`state:skills`，按 `hostAuthority` 隔离本机与不同远端主机）和 `IFileWatcherService` 事件驱动静默重拉。
- **插件技能根刷新所有者**：插件发现仍由启动路径 `resolveStartupPlugins` 与 CLI 实时解析入口 `resolveLCodePlugins` 所有（两者传同一份 `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`）；技能端口只在 load 未命中时重调用后者刷新自己的内存副本，不落盘、不提供第二个写入口。

```mermaid
sequenceDiagram
    participant Disk as SKILL.md / CLI config
    participant FW as Host FileWatcherService
    participant SS as Host SkillsService
    participant UI as SkillsSection / Composer (/ 与 $)
    participant BC as BroadcastService (state:skills)
    participant RT as CLI AgentRuntime (Active / Prewarm)

    alt AI 工具 (skill-creator / Write / Bash) 或外部创建/编辑/删除技能
        Disk->>FW: 技能根或已存在父目录变更事件
        FW-->>UI: 防抖触发静默 list() 与目录版本推进
    else 设置页切换模式 / 删除 / 导入 / 远端同步
        UI->>SS: 串行写入 config 或删除目录
        SS->>Disk: 原子落盘
        UI->>BC: notifySkillsChanged(hostAuthority)
        BC-->>UI: 同窗口与跨窗口推进版本并静默刷新
    end

    UI->>SS: list() 返回最新 skills + watchPaths
    UI->>RT: skills/referenceCatalog(sessionId)
    RT->>Disk: 动态读取最新 config 覆盖并扫描技能根
    RT-->>UI: 返回最新 auto + manual 技能目录
    Note over RT: 下一轮 Turn 准备 (prepareTurnExecutionModel)
    RT->>Disk: discoverSkillsForContext 热刷新 skillLoadOutcome
    RT->>RT: rebuildContextPrefix（无变化时前缀字节不变，保留 KV-Cache）
```

## 验收场景

1. **会话内创建即用**：在已有会话（或已预热草稿）初始化完成后，于磁盘新建 `.lcode/skills/<name>/SKILL.md`（模拟 `$skill-creator` 或外部新建）：无需重开客户端或新建会话，`getSkillCatalog()` / `skills/referenceCatalog(sessionId)` 立即返回新技能；下一轮 Turn 上下文自动包含新技能且 `Skill` 工具可直接加载正文。
2. **运行期模式热切换**：会话运行期间修改 `config.json` 技能模式（`auto` ↔ `manual` ↔ `disabled`）：`getSkillCatalog()`、下一轮默认提示词 `Skills` 段与 `Skill` 工具加载权限同步生效；无变更轮次的前缀消息保持完全一致。
3. **首次建目录与外部文件变更自动刷新**：工作区初始不存在 `.lcode/skills` 目录时打开设置「技能」页，随后在磁盘创建 `.lcode/skills/<name>/SKILL.md`、修改描述或删除目录，设置页自动无闪烁更新列表，无需手动点击刷新或重启客户端。
4. **跨窗口与面板同步**：技能模式变更、导入、删除或广播通知到达时，设置页与已打开的 Composer `/`、`$` 引用目录同步刷新且按 `hostAuthority` 隔离。
5. **驻留期安装插件即用**：agent 进程启动后安装或升级含技能的插件（不重启客户端）：首次 `SkillPort.loadSkill` 该插件技能触发一次重解析并成功加载（裸名与 `plugin:skill` 限定名均可）；随后 `discoverSkills` 目录包含该技能；加载不存在的技能仍抛 `Skill not found`，且不产生额外重解析循环。
