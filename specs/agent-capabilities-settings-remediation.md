# 设置页「Agent 能力」全面治理与修复

## 背景与范围

全面排查并修复「设置 → Agent 能力」下的五个核心模块（本地与远端 SSH/WSL/Docker 工作区、Desktop 与 Web 模式）：

1. **插件 / 插件市场 / 插件创建器**（不含电脑控制 Computer Use 插件内部逻辑）
2. **技能（Skills）**
3. **命令（Commands）**
4. **钩子（Hooks）**
5. **MCP 服务器（MCP Servers）**

本规格基于当前检出源码，以「单一事实源、单条写入路径、明确所有权与时序、本地/远端及 Desktop/Web 一致」为原则。

## 产品规则与状态所有者

### 1. 官方插件物理缓存与资料根（`LCODE_DATA_BASE_DIR`）

- 官方内置插件物理缓存目录固定为 `<pluginsStorageRoot>/cache/lcode-plugins-official/<name>/<version>`，活跃版本由 CLI 写入的 `marketplaces/zcode-plugins-official/bundled-marketplace.json` 权威指定；缺失分片时回退扫描 `cache/lcode-plugins-official/<name>/<version>`（跳过 `.backup`、`.seed-lock`、`.tmp-` 瞬态目录，版本号按数字感知降序选取最新）。
- `@lcode/shared/node` 的 `officialPluginCache.ts` 是服务侧解析官方插件缓存目录的唯一共享入口，供 `skillsService`、`commandsService` 与 `subagentsService` 复用，不再各自扫描已迁移删除的 `cache/zcode-plugins-official`。
- `skillsService`、`commandsService`、`hooksService`、`mcpSyncService`、`settingsSyncService`、Desktop `mcpUserDirectory` 以及 CLI `workspace-hook-trust-store` 统一遵循 `LCODE_DATA_BASE_DIR` / `setDataBaseDir()`，与 CLI `getDefaultConfigPath()` 保持同一用户配置文件位置（`<dataBaseDir>/.lcode/cli/config.json`）。
- 官方插件 ID 匹配统一通过 `canonicalizeLCodePluginId` 完成；新旧身份（`@lcode-plugins-official` 与 `@zcode-plugins-official`）在创建器预填、技能/命令范围投影、图标与国际化映射中保持一致，同时不误匹配第三方同名插件。

### 2. 插件、添加插件市场与插件创建器

- **插件创建器**：`pluginCreatorPrefill` 仅接受官方启用态插件创建器（`canonicalizeLCodePluginId(entry.pluginId) === LCODE_PLUGIN_CREATOR_ID && entry.scope === "plugin" && entry.enabled`），`usePluginCreator` 传递目标工作区完整解析上下文（含 `remoteSessionId`/`remoteTarget`）。
- **商店与添加插件市场导航**：
  - 当底层 `workspaceMainView` 已经是 `"plugin-store"` 时，从设置页再次触发「浏览插件」或「添加 → 添加插件市场」，`App.tsx` 必须同样调用 `preserveNextSettingsExit()`，防止关闭设置层时被 `useWorkspaceMainViewSettingsExit` 踢回对话页。
  - `PluginStorePage` 消费 `pluginStoreNavigation` 目标必须幂等且兼容 React StrictMode 双调用，避免 `intent: "add-marketplace"` 或 `pluginId` 在首次渲染中被提前清空。
  - `AddMarketplaceSourceDialog` 在远端工作区隐藏本机目录选择器与本机拖拽提示，避免把 Windows/macOS 本地路径提交给远端 Linux Host；用户编辑输入时清除过期的添加错误提示。
- **市场源解析与发现（CLI）**：
  - `findMarketplaceManifestPath` 支持 `.lcode-plugin/marketplace.json`、`.claude-plugin/marketplace.json`、`.codex-plugin/marketplace.json` 与根目录 `marketplace.json`。
  - `parseMarketplaceSourceInput` 去除首尾成对引号，正确规范化 GitHub 仓库 URL（尾部 `/`、`/tree/<ref>`、`/tree/<ref>/<subpath>`、`/blob/<ref>/<file>`），并在 Windows 上使用 `HOME || USERPROFILE || homedir()` 展开 `~`。
- **插件变更后联刷新**：`PluginsSection` 完成插件启停、恢复默认配置、更新或卸载后，与 `PluginStorePage` 一致失效预热草稿会话、刷新共享技能与斜杠命令状态。

### 3. 技能（Skills）

- `skillsService` 写入 `~/.lcode/cli/config.json` 必须通过带文件锁与原子写盘的 `updateConfigDocument`，禁止无锁读改写或在读失败时以 `{}` 覆盖整个 CLI 配置。
- 解析 `skills`/`skill` 模式覆盖使用 `safeParse` 容错非法条目，规范化 Windows 盘符大小写；删除技能时同步清理其残留模式覆盖。
- 发现插件技能时传入 `workspacePath`，合并用户与工作区 `.lcode/config.json` 中的 `plugins.enabled`、`plugins.dirs`、`plugins.enabledPlugins`、`plugins.suppressedBuiltins`，并同时支持默认 `skills/` 与显式 `manifest.skills`（与 CLI `plugin-roots.ts` 一致）。
- 修复 `filterNestedScanRoots` 反转逻辑（保留父根、移除被覆盖的嵌套子根）及 `workspacePath === homedir()` 时的作用域覆盖冲突。
- `SkillsSection`：
  - 监听插件列表启用态变化，解决 `TabsContent forceMount` 下切换插件后技能列表和计数陈旧的问题。
  - 新建技能按钮优先匹配官方启用态 `LCODE_SKILL_CREATOR_ID`，缺失时显式警告而非生成无路径占位引用。
  - 删除技能与外部导入后刷新共享 `useSkillStore`；展示描述走 `resolveSkillDisplayDescription`（同时补齐 `builtinSkillI18n.ts` 的 `lcode-plugins-official` 与 `lemon-workflow` 标记）；远端目标不调用本机文件管理器；`useSkillStore` 增加异步过期响应守卫。
- 远端技能同步归档（`skillSyncArchive` / `skillSyncService`）兼容安全符号链接与嵌套技能 `basename` 兜底名。

### 4. 命令（Commands）

- `commandsService`：
  - 通过共享插件配置发现解析官方插件缓存与工作区插件配置，并在 `PluginCommand` 上发出 canonical `pluginId`（同时保留 `pluginMarketplace`）。
  - `updateCommandFile` 必须在删除 `oldFilePath` 之前完成路径越界检查与新路径冲突校验，彻底消除改名冲突导致的数据丢失；`writeCommandFile`、`updateCommandFile`、`deleteCommandFile` 均强制校验路径位于合法命令根内。
  - 合并 `.lcode/commands` 与 `.agents/commands`（不再截断 `.agents/commands`）；按作用域独立去重（不再跨项目/用户作用域吞掉同名用户命令）；子目录命令命名空间对齐 CLI 的 `:` 分隔符；支持符号链接子目录；同时包含插件默认 `commands/` 与显式 `manifest.commands`；路径启用覆写键统一规范化。
  - `CommandFileParser` 仅在首行为 `---` 时解析 frontmatter（先归一化 `\r\n`），防止无 frontmatter 的 Markdown 水平分割线被误吞。
- 命令 UI：
  - `selectCommandsForScope` 与 `CommandsSection` 使用 `canonicalizeLCodePluginId` 匹配插件命令。
  - `SettingsPage` 为命令分区补充 `key`，`PluginsSection` 透传 `remoteSessionId`/`remoteTarget`，保存前检查 `rpcReady`。
  - 命令增删改启停/导入后同步刷新 Composer `/` 斜杠命令列表并失效预热草稿会话。
  - `CommandForm` 校验规则对齐 CLI 命令名约束（禁止前导 `-`/`_`、提示内置保留名）。

### 5. 钩子（Hooks）

- **唯一写入与最小影响**：`hooksService.saveHooksImpl` 仅写回实际变更或已存在对应钩子配置的目标文件，禁止编辑用户钩子时在工作区新建/污染 `.lcode/config.json`；写入前使用 `workspaceHooksConfigSchema` 校验，避免脏配置破坏整个 CLI `config.json`；Windows 原子重命名增加 `EPERM`/`EBUSY`/`EACCES` 有限重试。
- **启用语义对齐 CLI**：
  - 用户钩子的根 `enabled` 仅由用户 `config.json` 决定，不混入项目 `.lcode/config.json`。
  - 当文件根 `hooks.enabled` 由 `false` 翻为 `true` 以启用单个钩子时，同文件其余保持停用的兄弟钩子显式落盘 `enabled: false`，防止被意外批量启用。
  - `fromLegacyHooksConfig` 保留 `custom` 字段且仅对 `command` 类型复制 `async`/`shell`。
- **导入、表单与范围**：
  - `hooksStore.importHook` 将导入副本标记为 `editable: true`，修复导入被静默丢弃的问题。
  - `hooksStore` 支持无工作区时读写用户钩子、串行化变更防并发竞态，并透出 `trustStoreCorrupt`。
  - `HooksSection` 传 `configScope` 给插件管理、校验 `pluginStore` 目标一致性、过滤内部/缺失/停用插件并修复插件钩子作用域映射、在加载/切范围期间禁用表单保存防清空既有钩子、合并运行态 `workspaceHookReviewStore` 信任态、修复 `useLCodeSessionService` 条件 Hook 崩溃，并在 `SettingsPage` 补齐 `key`。
  - `HookForm` 校验正数 `timeout`（支持小数秒）与 `customJson`、允许清除 `shell: true`、修复中英文 matcher 占位符为 `Write|Edit|Bash`。
  - CLI `respondWorkspaceHookReview` 与 `revokeWorkspaceHookTrust` 同步刷新同工作区其他会话的信任状态；`WorkspaceHookPendingBanner` 优先命中当前 `sessionId` 绑定并透传 `remoteSessionId` 与工作区范围。

### 6. MCP 服务器（MCP Servers）

- **单路径宿主路由与 Web 模式可用**：
  - `mcpStore` 的全部写操作（`addScopedMcpServer`、`updateScopedMcpServer`、`deleteScopedMcpServer`、`toggleServer`）接受显式 `directoryService?: IMcpSyncService`；`McpSettingsSection` 显式传入当前 Scope 的 `services.mcpSyncService`，禁止跨 Host 误写到激活 Tab 宿主。
  - 无本机 Desktop IPC 通道（Web 模式）时，本地工作区同样通过 `services.mcpSyncService` 读写配置。
  - `deleteScopedMcpServer` 改为 `async` 并等待落盘完成；持久化失败时回滚乐观状态并向用户反馈错误，不再静默吞错。
  - `enabledStates` 在切换宿主/工作区时清空、删除时清理；刷新时磁盘 `enabledBySource` 优先于陈旧内存 `prev?.enabled`；`buildServerList` 保留 OAuth `authorization`/`failureKind`/`serverRequestId`；`makeServerId` 使用完整路径哈希避免冲突；`loadMcpFromUserDirectory` 按 `(workspaceKey, directoryService)` 合并在途请求。
- **远端导入与远端插件 MCP**：
  - 远端工作区服务集合（`remoteWorkspaceServiceCollection.ts` 与 `remoteWorkspaceSessionServices.ts`）透传远端 `settingsSyncService`（并在 `ExternalAgentImportDialog` 切换目标/开关时重置扫描与选中态），修复技能/命令/MCP 远端外部导入误操作本机的问题；`/ws/remote/:id` 同步补齐能力服务注册。
  - `McpSettingsSection` 改用 `useWorkspaceServicesResolution` 并受 `rpcReady` 门控；编辑时按 `workspaceIdentity` 定位所属工作区；在已连接的远端 SSH/WSL 工作区展示远端插件 MCP；配置加载失败时展示错误与重试入口而非永久隐藏操作栏；不再回写废弃的 `enable: false`；`PluginMcpEditor` 保存后触发状态重探测；启用切换消除重复 `mcp/list`。
- **表单、存储与协议对齐**：
  - `.agents/mcp.json` 回退记录的更新/删除遵循 `location`，不再复活或清空其余 `.agents` 服务器；Desktop `mcpUserDirectory` 补齐跨进程文件锁 `withFileLock`。
  - `McpServerForm` 容错非法 `versionProbeTimeoutMs`、切换 JSON 模式 Scope 不覆盖用户输入、保留 `http_headers`、保存前校验 `headers`/`oauth` JSON、支持 JSON 模式改名。
  - 协议与 CLI：`LCodeAgentMcpServer` / `lcodeProtocolMcpServerSchema` / `protocol-mcp-config.ts` 保留 stdio `cwd`；CLI 配置 schema 归一化 `type: "streamableHttp"` → `"http"`；`mcp/list` 支持可选 `configScope`；连接池对 `session` 隔离的 stdio MCP 将 `workingDirectory` 纳入 key；`lcodeAgentService` 在 `mcp/list` 超时重试前真正重启失效的 `mcp-status` client。

```mermaid
sequenceDiagram
  participant UI as 设置页（插件/技能/命令/钩子/MCP）
  participant Store as Zustand Store（按目标 Host 隔离）
  participant Host as 目标 Host Service（Local / Remote）
  participant CLI as lcode-cli 配置与运行时权威
  UI->>Host: 经 useWorkspaceServicesResolution(rpcReady) 发起读写
  Host->>CLI: 同资料根(LCODE_DATA_BASE_DIR) + 文件锁原子写盘 / 协议 RPC
  CLI-->>Host: 权威列表（lcode-plugins-official / bundled-marketplace / 合并配置）
  Host-->>Store: 校验 targetKey 一致后回写投影
  Store-->>UI: 刷新本页计数 + 失效预热草稿 + 同步斜杠命令/技能
```

## 交付与验收

1. 官方插件缓存解析与服务发现单测：验证 `cache/lcode-plugins-official` 与 `bundled-marketplace.json` 优先、瞬态目录跳过、数字版本降序、工作区插件覆盖与 `LCODE_DATA_BASE_DIR` 一致性。
2. 插件与市场测试：验证 `pluginCreatorPrefill` 兼容 `@lcode-plugins-official` 与 `@zcode-plugins-official`、拦截第三方同名；验证 `App` 在 `workspaceMainView === "plugin-store"` 时从设置再次打开市场保留主视图；验证 `findMarketplaceManifestPath` 支持 `.lcode-plugin/marketplace.json` 及 `parseMarketplaceSourceInput` 规范化 GitHub 尾斜杠/`/tree/`/`/blob/`/引号/Windows `~`。
3. 技能与命令测试：验证 `skillsService` 原子锁写与容错、嵌套根过滤与删除清理；验证 `commandsService` 改名冲突不删原文件、越界拒绝、`.agents` 合并、跨作用域不互相吞掉、`:` 命名空间、`CommandFileParser` 不吞水平分割线，以及 UI 规范化插件 ID 投影。
4. 钩子测试：验证旧版钩子导入持久化成功、仅写修改侧配置、非法 `timeout`/`customJson` 被拦截、根 `hooks.enabled` 切换不误启兄弟钩子、无工作区可管理用户钩子、`useLCodeSessionService` 无条件 Hook 崩溃。
5. MCP 测试：验证跨 Host 写隔离、Web 模式经 `mcpSyncService` 读写、`.agents/mcp.json` CRUD、`enabledStates` 不跨宿主泄漏、`cwd` 透传协议、`streamableHttp` 归一化、表单防崩溃与 JSON 校验。
6. 执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与相关单元测试/回归测试，确认 0 新增架构违规并真实记录全部验证结果。

## 验证记录

- `pnpm architecture:check --changed`：通过（`architecture: OK`，`violations: 0, baseline: 0, new: 0`）。
- `pnpm typecheck`：通过（CLI 27/27 任务 + 全部 Monorepo 工作区 0 错误）。
- Lint 与格式：
  - 本次全部 74 个根工作区修改/新增代码文件执行 `oxlint`：0 warning、0 error；`oxfmt --check` 全部格式一致。
  - `pnpm --dir packages/formal-proof lint`：通过（0 warning、0 error）。
  - `pnpm --dir apps/lcode-cli lint`：通过（14/14 包 0 error）；新增/修改的 3 个 CLI 脚本与测试文件单独 `oxlint`：0 warning、0 error。
  - 根 `pnpm lint` 失败仅由任务外既有文件触发：未追踪构建产物 `packages/desktop/.iced-host/*`（25 个文件）与既有本地脏文件 `packages/web/test/conversation-reading-preview.test.mjs`（428 行 > 400）；按仓库原则保留未改动。
- 单元测试（共 33 项，全部通过）：
  - Shared / Services / Desktop（19/19 通过）：`officialPluginCache.test.ts`、`skillsService.remediation.test.ts`、`commandsService.remediation.test.ts`、`hooksService.remediation.test.ts`、`mcpSyncService.remediation.test.ts`、`configImport.test.ts`、`mcpStatusIsolation.test.ts`、`mcpWorkspaceScope.test.ts`、`remoteWorkspaceSessionServices.{gitBackup,runtimeEnvironment}.test.ts`、`remoteWorkspaceServiceCollection.memorySettings.test.ts`。
  - UI（10/10 通过）：`packages/ui` 下 `src/settings/mcpSettingsShared.test.ts`、`src/settings/agentCapabilitiesRemediation.test.ts`。
  - CLI（4/4 通过）：`apps/lcode-cli/packages/adapters/src/plugins/marketplace-source-input.remediation.test.ts`、`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/protocol-mcp-config.remediation.test.ts`。
- 未执行项说明：当前无头校验环境未运行 Electron 桌面端 / 真实远端 SSH 主机交互 E2E，上述交互改动已通过对应单元测试与静态类型/架构门禁验证。
