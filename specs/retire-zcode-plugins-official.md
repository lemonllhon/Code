# 彻底清退 `zcode-plugins-official` 与 ZCode 插件同步遗产

## 背景与目标

LCode 作为独立产品独立维护自身内置插件与个人市场生态，不再从 ZCode 同步任何官方插件、市场目录或 CDN 资产。

此前代码库同时保留了两套标识：

- 物理缓存目录已改为 `plugins/cache/lcode-plugins-official/`；
- 但逻辑市场 ID、市场目录（`plugins/marketplaces/zcode-plugins-official/`）、SEA 资产键、数据目录（`resolveLCodePluginStorageId`）与多处配置别名仍沿用 `zcode-plugins-official`；
- 同时 `official-plugin-definitions.ts`、`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`、`pluginIconSource.ts` 与 `featureSuggestedPrompts.ts` 中仍残留从未随 LCode 分发的 ZCode 插件（`documents`、`pdf`、`presentations`、`spreadsheets`、`image-search`、`android-emulator`、`ios-simulator`、`restore-legacy-sessions`、`wind`、`hexin`、`tianyancha`、`lark-cli`）及 `https://cdn-zcode.z.ai/...` 图标 URL。

本规格定义将 LCode 官方插件与市场体系彻底收敛为单一的 `lcode-plugins-official`，清退所有 ZCode 市场/插件遗产，并保证存量用户机器（本机与远端 SSH/WSL/Docker Host）升级时能够自动、安全、幂等地清理历史磁盘残留，不再产生幽灵个人市场或幽灵缺失插件。

## 产品规则与架构边界

### 1. 单一官方市场与插件身份（唯一事实源）

- `@lcode/contracts`：`LCODE_OFFICIAL_PLUGIN_MARKETPLACE = "lcode-plugins-official"`；`isOfficialMarketplaceId(id)` 仅认 `"lcode-plugins-official"`。
- `@lcode/shared`：`LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "lcode-plugins-official"`；取消逻辑 ID 与缓存 ID 拆分（移除 `LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID`、`resolveLCodePluginCacheMarketplaceId`、`resolveLCodePluginStorageId`、`lcodePluginIdAliases` 及 `LCODE_*_LEGACY_PLUGIN_IDS`）。
- 官方内置插件统一且唯一归属 `lcode-plugins-official`，仅保留仓库真实拥有的 8 个 LCode/Lemon 内置插件：
  1. `node-repl-host@lcode-plugins-official`（内部共用执行宿主，默认启用，UI 隐藏）
  2. `browser-use@lcode-plugins-official`（默认启用）
  3. `computer-use@lcode-plugins-official`（默认启用）
  4. `lcode-guide@lcode-plugins-official`（默认启用）
  5. `plugin-creator@lcode-plugins-official`（默认启用）
  6. `skill-creator@lcode-plugins-official`（默认启用）
  7. `lemon-workflow@lcode-plugins-official`（默认启用）
  8. `lemon-video-studio@lcode-plugins-official`（默认关闭）
- `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 在 `@lcode/shared` 与 `@lcode/bootstrap` 中保持严格一致（以上 7 个默认启用内置插件）。
- 插件物理目录全部统一为 `lcode-plugins-official`：
  - 市场清单：`plugins/marketplaces/lcode-plugins-official/{bundled-marketplace.json,marketplace.json}`
  - 插件缓存：`plugins/cache/lcode-plugins-official/<name>/<version>/`
  - 插件数据：`plugins/data/<name>@lcode-plugins-official/`
  - SEA 资产键：`lcode-official-plugins/lcode-plugins-official/<name>/<version>/...`

### 2. 退役边界与存量自动清理（防回流、不留幽灵）

- 常量 `RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official"` 与 `isRetiredOfficialPluginMarketplaceId` / `isRetiredZCodePluginId` / `isRetiredOfficialPluginMarketplaceSource` **仅用于封禁与清理**，绝不作为运行时身份、回退别名或同步来源。
- **配置层（`config.json`）**：
  - `loadFileConfig` 与 `normalizePluginConfig` 自动剔除 `plugins.enabledPlugins`、`plugins.options`、`plugins.suppressedBuiltins` 中的 `*@zcode-plugins-official` 键，以及 `plugins.extraKnownMarketplaces` 中的 `zcode-plugins-official` 或 `cdn-zcode.z.ai` 来源；无文件锁争用时原子落盘清理结果，避免升级后在设置页投影出 `packageStatus: "missing"` 的幽灵插件。
  - `pluginConfigDiscovery.ts` 与 `subagentsService.ts` 同步过滤退役的 `@zcode-plugins-official` 键。
- **市场与安装库存（`plugins/` 存储根）**：
  - `ensureDefaultPluginMarketplaces` / `loadKnownMarketplacesSync` 自动剔除 `known_marketplaces.json` 中 `id === "zcode-plugins-official"` 或指向 `cdn-zcode.z.ai` 的记录，确保只注册 `id: "lcode-plugins-official"` 的 `builtin` 官方市场，防止旧记录降级成损坏的个人来源。
  - `addMarketplace` 永久拒绝 `cdn-zcode.z.ai` 来源与声明 `name === "zcode-plugins-official"` 或 `name === "lcode-plugins-official"` 的外部市场。
  - `retireLegacyZCodePluginInventory`（受 `withPluginStorageLock` 保护，同进程同目录幂等执行）自动清理：
    1. `known_marketplaces.json` 中的 `zcode-plugins-official` / 退役 CDN 条目；
    2. `marketplaces/zcode-plugins-official/` 历史市场目录；
    3. `cache/zcode-plugins-official/` 历史缓存目录（仅删真实目录，不跟随符号链接）；
    4. `installed_plugins.json` 中 `marketplace === "zcode-plugins-official"` 或 `id.endsWith("@zcode-plugins-official")` 的历史记录；
    5. `marketplaces/lcode-plugins-official/cdn-marketplace.json` 及 `cache/lcode-plugins-official/` 中可证明来自 `.zcode-plugin-seed.json` 或被替代 `Z.ai` 发布者的旧缓存。
  - 严禁触碰当前 `lcode-plugins-official` 资产与用户的个人市场/个人插件安装。

### 3. UI、图标与推荐提示词去 ZCode / 去 CDN 化

- 移除 `official-plugin-definitions.ts` 与 `featureSuggestedPrompts.ts` 中的 `https://cdn-zcode.z.ai/...` 外部资源链接。
- `pluginIconSource.ts` 仅维护 LCode 7 个可见内置插件的本地打包图标（全部 keyed by `@lcode-plugins-official`）；移除无对应插件的 ZCode 遗留 PNG 资源引用与文件。
- `featureSuggestedPrompts.ts` 移除绑定已停用 ZCode 插件（`documents`/`pdf`/`presentations`/`spreadsheets`/`lark-cli`/`wind`/`hexin`/`tianyancha`）的失效推荐项，保留并全部使用本地打包图标（`browser-use.svg`、`computer-use.svg`、`terminal.png`、`finder.png`）渲染 LCode 自身推荐项。
- `PluginStoreListView.tsx` 移除 `restore-legacy-sessions` 特判；`builtinSkillI18n.ts` 移除 `/zcode-plugins-official/` 与已删除 ZCode 插件目录标记；`CONTEXT.md` 与 `apps/lcode-cli/README.md` 同步更新为纯 LCode 事实。

```text
启动 / 刷新
  └─ CLI withPluginStorageLock(pluginStorageRoot)
       ├─ 1. retireLegacyZCodePluginInventory: 清理 known_marketplaces / marketplaces/zcode-plugins-official / cache/zcode-plugins-official / installed_plugins 中的 zcode 残留
       ├─ 2. ensureDefaultPluginMarketplaces: 确保唯一 builtin 市场 lcode-plugins-official
       ├─ 3. loadFileConfig / normalizePluginConfig: 剔除 config.json 中 *@zcode-plugins-official 键与退役来源
       └─ 4. seedBundledOfficialPlugins -> marketplaces/lcode-plugins-official/bundled-marketplace.json + cache/lcode-plugins-official/<name>/<ver>
```

## 验收标准

1. 代码库运行面（除退役封禁常量、清理器及验证清理行为的测试外）不再存在任何 `zcode-plugins-official` 市场 ID、插件 ID、缓存路径、`cdn-zcode.z.ai` 插件图标或 ZCode 幽灵官方插件定义。
2. 8 个 LCode 内置插件在 CLI、SEA、Remote staging、Services、UI、图标与 `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 中全部统一为 `@lcode-plugins-official`。
3. 存量含 `zcode-plugins-official`（`known_marketplaces.json`、`marketplaces/zcode-plugins-official`、`cache/zcode-plugins-official`、`installed_plugins.json`、`config.json`）的测试目录启动后自动清理干净，且不影响个人市场、个人插件及当前 `lcode-plugins-official` 资产；尝试添加 `zcode-plugins-official` 市场或 `cdn-zcode.z.ai` URL 被明确拒绝。
4. 通过 `pnpm typecheck`、`pnpm architecture:check --changed`、变更范围 `oxlint`/`oxfmt`、CLI lint 及全部插件/能力相关单元测试与脚本回归测试。

## 验证记录

- `pnpm architecture:check --changed`：通过（`architecture: OK`，`violations: 0, baseline: 0, new: 0`）。
- `pnpm typecheck`：通过（CLI 27/27 任务 + 全部 Monorepo 工作区 0 错误）。
- Lint 与格式：
  - 本次全部 41 个根工作区修改代码文件执行 `oxfmt` 与 `oxlint`：0 warning、0 error。
  - `pnpm --dir apps/lcode-cli lint`：通过（14/14 包 0 error）；`pnpm --dir packages/formal-proof lint` 与 `pnpm --dir packages/lcode-cua lint`：均 0 warning、0 error。
  - 根 `pnpm lint` 仍仅在任务外既有文件失败（未追踪构建产物 `packages/desktop/.iced-host/*` 与既有本地脏文件 `packages/web/test/conversation-reading-preview.test.mjs`），按约束保留未改动。
- 自动化测试（共 146 项，全部通过）：
  - Shared / Services / CLI / CUA / Scripts（132/132 通过）：`plugin-identity.test.ts`、`officialPluginCache.test.ts`、`skillsService.remediation.test.ts`、`commandsService.remediation.test.ts`、`hooksService.remediation.test.ts`、`mcpSyncService.remediation.test.ts`、`file-config.test.ts`、`lint-baseline.test.ts`、`marketplace-source-input.remediation.test.ts`、`protocol-mcp-config.remediation.test.ts`、`broker-server.test.js`，以及 12 个 `scripts/*.test.mjs` 插件发布与品牌隔离测试套件。
  - UI 单元测试（10/10 通过）：`packages/ui` 下 `src/settings/mcpSettingsShared.test.ts`、`src/settings/agentCapabilitiesRemediation.test.ts`。
  - Desktop Playwright UI E2E（4/4 通过）：`builtin-plugin-icons.e2e.test.mjs`、`builtin-plugin-policy.e2e.test.mjs`、`plugin-source-retirement.e2e.test.mjs`、`plugin-store-toggle.e2e.test.mjs`（确认离线本地图标、0 外部 CDN 请求、内置不可卸载与退役源隐藏）。
