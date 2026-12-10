# 后端全栈死代码清理与结构化架构重组规范

## 1. 背景与目标

LCode 后端采用本地优先（Local-First）的多进程分层架构，横跨：

1. **接入与宿主业务服务层**：`packages/desktop`（Electron Main / Host / Preload / Scheduler）、`packages/server`（Hono + WebSocket + stdio + Remote Attachment）、`packages/rpc`、`packages/services`、`packages/shared`、`packages/client`、`packages/provider`、`packages/provider-node`、`packages/lcode-cua`、`packages/lcode-server-cli`。
2. **AI Agent 独立运行时**：`apps/lcode-cli`（内嵌多子包工作区，经 `@lcode/shared/lcode-protocol` 与 `lcode-protocol-v4` 同宿主 stdio 通信）。
3. **原生极速执行守护进程**：`crates/lcode-execd`（`execd-protocol`、`execd-os`、`execd-vfs`、`execd-builtins`、`lcode-execd` 5 个 Rust Crate）。
4. **云端边缘无状态中继**：`cfworker-remote`（Cloudflare Workers + Durable Objects 远控隧道与发行目录）。

经过多轮架构演进（如 V4 会话流迁移、Ripgrep / `lcode-execd` Tier-0 搜索替换、上游鉴权插件升级），仓库内残留了零消费占位子包、被 `index.ts` `export *` 屏蔽的死模块、零调用僵尸 RPC 方法、220+ 项未引用导出、冗余 Cargo 依赖/Feature 以及跨目录扁平堆积与循环依赖。

本规范约束**第二阶段（死代码与冗余依赖清理）**与**第三阶段（目录结构化重组、循环依赖清零与路径归一化）**的边界、不变量与验收标准。

---

## 2. 状态所有权与不可变红线（Invariants）

```text
[ Renderer / Mobile Web (@lcode/ui) ]
        │  @lcode/rpc (IPC / WS) — 仅移除四端均 0 调用的僵尸方法，保留全部活跃与受测契约
        ▼
[ Host Services (@lcode/services + @lcode/desktop Host + @lcode/server) ]
        │  stdio (@lcode/shared lcode-protocol + V4) — 保持 continuous / replayable 双链路序列与快照语义零变更
        ▼
[ Agent Runtime (apps/lcode-cli) ]
        │  JSON Line IPC (execd-protocol v1) — 保持 7 类 ClientRequest 与 10 类 ServerFrame 100% 兼容
        ▼
[ Rust Native Daemon (crates/lcode-execd) ]
```

1. **零业务行为与状态所有者变更**：
   - 不改变任何可变状态的唯一 Owner / Lease、CommandInbox 串行准入、跨 Host 路由（如 `taskRealtimeBus` 的 `SessionMessageDeliver` 保守保留）、桌面 `desktop-continuous` 实时流与手机 `web-remote-replayable` 恢复流事件顺序。
2. **跨进程协议与持久化兼容性保护**：
   - 严禁改动 `node:sqlite`（`apps/lcode-cli` `SqliteSessionStore` 与 `packages/services` `tasks-index.sqlite`）的任何表结构、索引、列定义或历史 Migration ID。
   - 严禁修改 `cfworker-remote` Durable Object 导出类名 `Room` 及存储键（`room`、`hostGen`、`dataGen`、`hostAuthHash`）或 `x-zcode-remote-access-key` 兼容双读。
   - 严禁误删打包期外部化原生依赖（如 `packages/desktop` 的 `koffi`、`@electron/osx-sign`）。
3. **清理与重构物理隔离**：
   - 第二阶段仅做死代码、僵尸 RPC 方法、冗余导出与依赖清理，不搬迁活跃业务目录；独立通过全套 TS + Rust 编译、测试与 `verify:pre-push` 后单独提交。
   - 第三阶段在用户明确确认后，再执行目录领域化重组、消除 9 组生产运行时循环依赖与 `#src/*` 路径归一化。

---

## 3. 第二阶段：分批清理范围

1. **批次一（废弃独立模块、空占位子包与 Rust 死代码）**：
   - 移除零消费占位子包 `apps/lcode-cli/packages/swift-bridge/` 及过期嵌套锁文件 `apps/lcode-cli/pnpm-lock.yaml`（清理本地未跟踪空编译缓存目录 `apps/lcode-desktop-iced/`）。
   - 移除 11 个经全仓证实 `0` 生产与测试引用的孤立/桶屏蔽模块：
     - `apps/lcode-cli/packages/adapters/src/fs/text-search-javascript.ts`
     - `apps/lcode-cli/packages/adapters/src/auth/bigmodel-oauth.ts`
     - `apps/lcode-cli/packages/contracts/src/tools/apply-patch.ts`
     - `packages/provider-node/src/provider-auth/plugins/vendor-devin-images-patch.mjs`
     - `packages/provider-node/src/provider-auth/plugins/vendor-followup-patch.mjs`
     - `packages/provider-node/src/provider-auth/plugins/vendor-zed-organization-patch.mjs`
     - `packages/services/src/cua-permission-broker/cuaAgentAdmissionGate.ts`
     - `packages/shared/src/assistant-presentation.ts`
     - `packages/shared/src/background-bash-jobs.ts`
     - `packages/shared/src/endpointHostname.ts`
     - `packages/shared/src/lcode-protocol-v4/wire-reassembly.ts`
   - Rust 侧清理：`crates/lcode-execd/crates/lcode-execd/src/main.rs` 中只写未读的 `shutting_down` 原子变量；`crates/lcode-execd/crates/execd-builtins/src/lib.rs` 中零调用的 `BuiltinCtx::child_without_stdin`。
2. **批次二（跨进程零调用僵尸 RPC 方法清理）**：
   - 从 `ILCodeTaskService` + `LCodeTaskServiceAdapter` 移除 13 个 V4 迁移后全仓 `0` 调用的方法（`promoteTaskCommand`、`cancelTaskCommand`、`stopGeneration`、`respondPermission`、`closeTask`、`archiveWorkspaceTasks`、`getTaskSnapshotBody`、`getTaskSnapshotRef`、`getTaskSnapshotToolCallsSlice`、`getTaskModelSelection`、`setAssistantMessageFeedback`、`scanImportableClaudeSessions`、`branchTaskFromPrompt`）。
   - 从其余 11 个宿主 Service 接口与实现中成对移除 16 个全仓 `0` 调用（且 `0` 测试引用）的方法（`ICommandsService.getPrimaryUserCommandsDirectory`、`IFeedbackService.{uploadAttachment,attachLogsFromExport,revealLogArchive}`、`IFileService.createDefaultWorkspace`、`ILCodeAgentService.{onDynamicStorageStartupState,listAutomations}`、`ILCodeSessionService.{promoteDeferredDraftSession,closeDeferredDraftSession}`、`IOAuthService.startOAuth`、`IOnboardingRecordService.{getRecords,clearRecords}`、`ISettingService.ensureDefaultProject`、`ISkillsService.buildPromptContext`、`ISubagentsService.getPrimaryUserAgentsDirectory`、`ISystemService.probeIntranet`）。
   - 保守保留 8 个有单测覆盖的宿主 RPC 方法及跨 Host `SessionMessageDeliver` 链路。
3. **批次三（文件内死函数清理与局部导出收窄）**：
   - 删除后端各包已确认全仓 `0` 引用的导出死函数（保留受管模块公开 `contract.ts` 必需契约），并将仅在定义文件内部消费的导出常量/类型收窄为模块内部私有声明；同步消除 `apps/lcode-cli/packages/core/src/tool/registry.ts` 存量 `oxlint` 警告。
4. **批次四（Workspace 依赖与声明校准）**：
   - Rust `Cargo.toml`：移除 `execd-protocol` 中未用的 `serde_json`、`execd-builtins` 与 `lcode-execd` 中未用的 `serde`，并将根 `Cargo.toml` 的 `tokio` features 收窄为实际使用的 `["rt-multi-thread"]`。
   - TS `package.json` & `knip.ts`：补齐 5 处测试幽灵依赖至对应 `devDependencies`（或校准测试导入），在 `knip.ts` 中显式登记原生/签名/Vite 插件同伴依赖（`koffi`、`@electron/osx-sign`、`tailwindcss`），同步刷新 `third-party/copied-components.json`、`third-party/inventory.json` 与 `THIRD-PARTY-NOTICES.md`。

---

## 4. 第三阶段：结构化架构重组、循环依赖清零与路径归一化范围

1. **运行时循环依赖清零（8 组强连通分量 → 0 组）**：
   - `@lcode/adapters`：将 `ConfigPortImpl` 与 `createConfigPort` 抽离至 `config/config-port.ts`，解除 `config-factory.ts` 对 `config/index.ts` 桶文件的反向依赖。
   - `@lcode/bootstrap`：将 `commandAdmissionOf` / `commandExecutionContextOf` 下沉至 `lcode-protocol-v4/commands/command-context.ts`，并新增 `upstream-deps.ts` 消除 `handlers/*` 的三层深相对导入。
   - `@lcode/contracts`：将 `compact` 与 `rewind` 共享的边界 Schema/辅助函数抽离至叶子模块 `compact/boundary.ts`。
   - `@lcode/core`：将 `withModelInvocationContext` 下沉至 `src/model-invocation-context.ts` 解除 `runtime` ↔ `tool` 值循环；`runtime/methods/subagent.ts` 改为 `import type { AgentRuntime }` + 构造器引用解除与 `agent-runtime.ts` 的双向值导入；`workflow-notification-copy.ts` 直接引用叶子 `notification-xml.js`。
   - `@lcode/dynamic-workflow`：从 `analysis/calls.ts` 抽离叶子原语至 `analysis/call-primitives.ts` 解除与 `array-methods.ts` / `promise-ops.ts` 的双向环；将流图常量提取至 `analysis/constants.ts` 解除 `flow-graph.ts` ↔ `flow-phase.ts` 环。
2. **`apps/lcode-cli` 核心包与官方内置插件物理分层**：
   - 移除 55 行的冗余包 `apps/lcode-cli/packages/shared-types`（通用 `JsonValue` / `RuntimeInfo` 收敛至 `@lcode/contracts`，CLI 专用运行参数类型下沉至 `packages/cli/src/types/cli-runtime-types.ts`）。
   - 将 8 个内置官方插件（`browser-use-plugin`、`lcode-cua-plugin`、`lcode-guide-plugin`、`lemon-video-studio-plugin`、`lemon-workflow-plugin`、`plugin-creator-plugin`、`skill-creator-plugin`、`superpowers-plugin`）迁移至 `apps/lcode-cli/plugins/*`，同步更新 `pnpm-workspace.yaml`、SEA/Desktop 打包探测路径、`@lcode/server-cli` 独立发行打包入口（`stageCli.ts`）与 Koffi 暂存测试夹具（保留打包态 `resources/glm/packages/*` 与 `runtime/packages/*` 兼容候选）。
   - 将散落在生产 `src/` 目录中的测试夹具迁入对应模块的 `testing/` 子目录。
3. **`@lcode/shared`、`@lcode/services` 与 `@lcode/desktop`（Main / Host）领域分层**：
   - `@lcode/shared`：保持根 `src/index.ts` 与 `package.json#exports` 全部公开子路径 100% 兼容，将 260+ 个根平铺契约归入 `src/protocol/ipc/*` 与 `src/domains/{session,workspace-git,providers,extensions,runtime-environment,settings,telemetry,ui-platform}/*`，收敛 `SessionMessageDeliveryResult` / `SessionMessageSendRequested` 跨进程重复类型。
   - `@lcode/services`：保持公开入口（`index.ts`、`node.ts`、`desktop-main.ts`、`scheduler.ts`、`storage-startup.ts`、`resource-profiling.ts`）兼容，按职责重组为 `di/*`、`foundation/*`（`fileWatcher` 统一为 `file-watcher`）与 `domains/{settings,providers,session,workspace-git,runtime-environment,extensions,terminal,desktop-integration}/*`，保留 6 个 `managed: true` 受管模块的内部四层结构并同步 `architecture-policy.yaml`，跨领域导入统一归一化为 `#src/*`。
   - `@lcode/desktop`：`src/main` 重组为 `{index.ts, lifecycle/*, windows/*, ipc/*, remote/*, telemetry/*, updates/*, browser-view/*, pet-market/*}`；`src/host` 重组为 `{index.ts, attachments/*, database-startup/*, automation-cron/*, telemetry/*, workspace-runtime/*}`，保持 Worker 入口与 `tsup.config.ts` 输出路径一致。
4. **Rust `execd-builtins` 与 `cfworker-remote` 模块化拆分**：
   - `crates/lcode-execd/crates/execd-builtins/src/`：将 `text.rs`（2,796 行）拆分为 `text/{mod.rs, stream_lines.rs, structured_data.rs, fs_mutation.rs, path_env.rs}`，将 `search.rs`（1,322 行）拆分为 `search/{mod.rs, rg_grep.rs, fd_find.rs}`。
   - `cfworker-remote/src/`：重组为 `{index.ts, rooms/{room-do.ts, control-frames.ts, multi-device-room.ts, pairing.ts, bridge-codec.ts}, releases/{release-catalog.ts, update-feed.ts}, site/website.ts}`，保持 Durable Object 导出类名 `Room` 与持久化 Key 零变更。

---

## 5. 验收标准

1. **双栈编译与静态检查全绿**：
   - `pnpm typecheck`（含 `apps/lcode-cli` 全部子包与根工作区 18 个 `tsc -b` 工程）零错误。
   - `pnpm lint`（根 `oxlint`、`formal-proof`、`apps/lcode-cli`）零警告、零错误。
   - `pnpm fmt:check`、`pnpm architecture:check`（全量与 `--changed`）、`pnpm verify:pre-push`（含 `verify:release-inputs --source=HEAD`）全部通过。
   - 后端生产代码运行时循环依赖 `0` 组，模块源码间 `../../../` 深层相对导入 `0` 处。
   - `crates/lcode-execd` 下 `cargo check --workspace --all-targets`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace` 全部通过。
2. **构建与核心回归测试通过**：
   - `pnpm --dir apps/lcode-cli build`、`pnpm --filter @lcode/server build`、`pnpm --filter @lcode/desktop build:no-runtime-assets` 成功构建。
   - `cfworker-remote` 的 `npm run typecheck` 与 `npm test`（49 项 workerd + 单元测试）全部通过。
   - 宿主服务、远端连接、Provider 路由、桌面进程边界恢复与 CLI 核心回归测试全部通过。
