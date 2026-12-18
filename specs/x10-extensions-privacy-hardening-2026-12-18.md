# X10（非 OAuth 剩余 3 项）：同名技能冲突持久策略、MCP 单服热重连与脱敏正则单条容错

## 1. 背景与范围

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`X10`** 非 OAuth 剩余 3 项（OAuth 插件 `risk` 与 Bidi 过滤已于前序提交落地）：
  1. **同名技能冲突持久策略**（来源 Magpie `54e5d67df`）
  2. **MCP 单服热重连并刷新工具列表**（来源 Magpie `1d3c36dd9`）
  3. **`privacy-rules.ts` 单条异常正则容错复核**（来源 plugins `word-guard` `9dac1c241`）

## 2. 设计与状态所有者

### 2.1 同名技能冲突持久策略

- **策略定义（`packages/shared/src/domains/extensions/skill-conflict-policy.ts`）**：
  - `strategy: "workspace-first" | "user-first" | "plugin-first"`（默认 `"workspace-first"`）。
  - `preferredPaths: Record<string, string>`（按归一化小写技能名绑定用户显式置顶的规范路径）。
  - 裁决顺序：先看 `preferredPaths[nameKey]` 是否命中候选；未命中或已删除时按 `strategy` 对应的作用域优先级（workspace / user / plugin）及路径字典序确定唯一胜出者。
- **持久化所有者**：`skillConflictPolicyStore.ts` 通过 `updateConfigDocument` 原子读写 `~/.lcode/cli/config.json` 的 `skillConflictPolicy` 字段（与其他 CLI 配置共享文件锁与原子替换）。
- **运行时与 UI 一致性**：
  - `NodeSkillAdapter.loadSkill` 读取冲突策略，对同名技能不再依赖字母序 `.find()`，始终稳定命中胜出候选。
  - `ISkillsService` 暴露 `getConflictPolicy` / `setConflictPolicy`；UI 仅在真实存在同名冲突时显示 `SkillConflictBanner`（零冲突零额外 UI 噪音）。

### 2.2 MCP 单服热重连与工具列表刷新

- **连接池原地热重连（`McpConnectOptions.forceReconnect`）**：
  - `McpConnectionPool` 与 `revalidateMcpPoolEntry` 在 `forceReconnect: true` 时跳过旧 `startupCatalog` 缓存与 `pingServer` 存活早退，仅对目标单个 `PoolEntry` 原地重新执行 `connectServer` 并调用 `rememberCatalog` 刷新工具列表，**不打断同池内其他已连接 MCP 服务，也不破坏共享该 entry 的活跃 lease 身份**。
- **协议与 UI 透传**：
  - `lcodeMcpListParamsSchema` 增加可选 `reconnectServerName`（旧 Agent 若不识别则忽略并在服务层容错重试）。
  - `apps/lcode-cli/packages/bootstrap/src/lcode-protocol/mcp.ts` 在传入 `reconnectServerName` 时只对该单服调用 `mcpPort.connectServer(..., { revalidate: true, forceReconnect: true })`，随后返回最新 `statuses`（含更新后的 `toolNames` / `toolCount`）。
  - `McpServerList` 每条已启用 MCP 行增加单服热重连图标按钮，点击即原地重连并刷新工具清单。

### 2.3 `privacy-rules.ts` 单条异常正则容错

- `findPrivacyMatches` 遍历 `policy.rules` 时，仅将 `new RegExp(rule.pattern, "giu")` 包裹在局部 `try/catch` 内：单条损坏正则跳过自身，绝不中断内置秘密/PII 识别与后续有效自定义规则；而有效 `block` 规则触发的 `"Privacy rule blocked the request"` 与预算超限异常仍照常向上抛出（不吞业务门禁异常）。
- 导出 `validatePrivacyRegexPattern(pattern)` 供表单校验与测试复用。

## 3. 验收场景

1. `privacy-rules-x10.test.ts`：包含损坏正则 `"[unclosed"` 的规则列表不会导致崩溃，紧随其后的有效 `redact` 规则、内置密钥识别和有效 `block` 规则均正常生效。
2. `skill-conflict-policy.test.ts` + `NodeSkillAdapter` 单测：同名技能在 `workspace-first` / `user-first` / `plugin-first` 与 `preferredPaths` 显式置顶下，发现与 `loadSkill` 返回一致胜出者，且配置重启后持久化生效。
3. `pool.test.ts` / `mcp-hot-reconnect.test.ts`：同一池连接 A、B 两个 MCP 服务，仅对 A 触发 `forceReconnect: true` 后，A 重连并获取到动态新增工具，B 连接计数保持 1（零中断）。
4. 全仓 `architecture:check --changed`、`pnpm lint`、`pnpm typecheck`、`licenses.mjs check` 与 `verify-release-inputs.mjs --source=index` 全通过。
