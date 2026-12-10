# Computer Use Helper 死代码清理、模块化重组与 1.0.6 发布准备

## 1. 背景与目标

在独立发布 macOS Computer Use Helper `1.0.6`（`cua-helper-v1.0.6`）之前，对 `@lcode/lcode-cua`（`packages/lcode-cua`）及其打包、服务集成边界执行一次与前后端同标准的**死代码清理**、**依赖收敛**与**模块化目录重组 + 超大模块拆分**，随后将 `packages/desktop/resources/macos-cua-helper-release.json` 升级至 `"1.0.6"`，一次性锁定新版 Helper 的 `sourceId`，避免后续优化再次触发 Helper 源码指纹漂移。

## 2. 状态所有者与打包不变量（不可破坏边界）

```text
Agent node-repl-host ──(@lcode/lcode-cua createComputerUseRuntime)──► Helper Broker Socket
                                                                            │
Desktop Host (@lcode/services) ──(@lcode/lcode-cua/broker/server)───────────┤ (唯一生命周期与 capability generation 所有者)
                                                                            ▼
Independent Helper Process (helper-entry.js + xa11y-native-loader.js) ──► @crowecawcaw/xa11y (唯一原生 UIA/AX/AT-SPI 与输入所有者)
```

1. **单一执行与输入所有者**：
   - 产品运行时（`createComputerUseRuntime`）固定且仅通过 capability-authenticated Helper broker 转发 14 方法契约；`node-repl-host` 与 Desktop Main/Host 进程绝不直接加载原生 UIA/AX 驱动或模拟本机输入。
   - 会话级无障碍快照（`snapshots` / `baselines`）与启动单飞表（`launchAttempts`）唯一归属 Helper 进程内的 `createXa11yProducer`。
   - PiP 会话状态机与帧绑定唯一归属 Helper 进程内的 `createPipSessionCoordinator`；Desktop Host 仅通过 `@lcode/lcode-cua/pip-session/node` 同步会话生命周期快照与事件。
2. **打包与跨平台入口不变量**：
   - `packages/lcode-cua/package.json#lcodeCuaRuntime`（`schema: 1`）的 Windows / Linux / macOS 入口保持根目录 `helper-entry.js` 与 `xa11y-native-loader.js`（满足 `packages/desktop/scripts/windows-cua-runtime-assets.mjs`、`packages/desktop/scripts/macos-cua-helper-app.mjs` 及 `packages/services` Windows/Linux dev runtime 校验）。
   - Helper 运行时闭包内的所有相对导入统一使用显式 `.js` 后缀、无符号链接、无包外越界引用，确保 `collectRuntimeModuleClosure(sourceRoot, ["helper-entry.js", "xa11y-native-loader.js"])` 递归收集与 SHA-256 清单计算确定性一致。
   - 保留全部有实际外部消费的公开 `exports` 子路径（`.`、`./frame-contract`、`./host-display-contract`、`./request-access-contract`、`./pip-session`、`./pip-session/node`、`./broker`、`./broker/server`、`./broker/ports`、`./broker/helperConstants`）。

## 3. 死代码与冗余依赖清理范围

1. **零引用公开子路径与废弃文件删除**：
   - 删除零调用子路径 `./broker/helperHealth`（`broker-helper-health.{js,d.ts}`）与 `./broker/socketPath`（`broker-socket-path.{js,d.ts}`）。
   - 退役已不在产品链路使用的 `@nut-tree-fork/nut-js` 本地驱动 seam：删除 `cua-driver.{js,d.ts}`、`e2e-local.mjs`（及 `package.json#scripts["e2e:local"]`）、`png.d.ts`；将仅供单测合成 2x1 PNG 夹具的 `png.js` 迁入 `src/testing/png-fixture.js`。
2. **模块内部死代码与未引用导出清理**：
   - `runtime.{js,d.ts}`、`index.d.ts`、`index.test.js`：移除本地驱动门与执行器（`createComputerUseRuntimeWithDriver`、`createBrokerPermissionGate`、`officialScreenshotResult`、`validateAction` 及 `ComputerUseRuntimeOptions` 中无外部调用的 `ensureBrokerAvailable` / `isKnownKeyName`），仅保留产品 broker 运行时与对应单测。
   - `broker-server.{js,d.ts,test.js}`：移除 Helper 独立进程化之前的宿主机遗留死代码（`cuaBrokerRefreshMarkerPath`、`publishCuaBrokerRefreshMarker`、`resolvePackagedNativeAddonPath`、`resolveInTreeAddonPath`、`loadRealNativeAddon`、`ROLE_TO_KIND`、`roleToKind`、`createAxReadOnlyMethods` 及对应类型定义）。
   - `broker.{js,d.ts}` 与 `packages/services/src/domains/desktop-integration/cua-permission-broker/index.ts`：移除全仓零调用的 `brokerErrorFactory` 六个错误工厂（`notAuthorized`、`notSelectable`、`notSettable`、`elementUnavailable`、`actionUnavailable`、`foregroundRequired`）及 services shim 中零消费的协议重导出。
   - 收敛包内零外部消费导出：`host-display-contract.{js,d.ts}` 移除未使用的 `CUA_APP_ASSOCIATIONS_MAX_META_BYTES`；`pip-session-server.js` 取消导出内部常量 `MAX_PIP_SESSION_FRAME_BYTES`；Helper 内部 `loadHelperXa11y` 保持模块私有。
3. **依赖与构建配置收敛**：
   - 从 `packages/lcode-cua/package.json#dependencies` 移除 `"@nut-tree-fork/nut-js"`，同步清理 `apps/lcode-cli/packages/node-repl-host/scripts/build.mjs` 与 `packages/desktop/tsup.config.ts` 中仅因旧本地驱动动态导入而保留的 `@nut-tree-fork/nut-js` external 配置。
   - 根 `package.json#devDependencies` 保留 `@nut-tree-fork/nut-js@4.2.6` 供桌面窗口 E2E（桌宠 / 快捷会话）与 `scripts/dependency-security.test.mjs` 使用；`desktop-native-package-policy.mjs` 保留 `!node_modules/@nut-tree-fork/**` 纵深防御拦截规则。
   - 清理 `knip.ts` 中 `packages/lcode-cua` 的 6 条冗余 `.d.ts` entry 配置，消除全部 Knip 配置告警。

## 4. 模块化目录拓扑与超大模块拆分（全生产文件 <= 400 行）

将原平铺在 `packages/lcode-cua/` 根目录的 73 个文件按职责域收敛为清晰分层结构，并将 `.architecture-legacy-file-limits.json` 中登记的 7 个超大生产文件全部拆分为 `<= 400` 行的无环高内聚子模块：

- **根目录保留入口**：
  - `index.js` / `index.d.ts`（`.` 公开运行时入口）
  - `helper-entry.js`（Windows/Linux/macOS Helper 进程启动与 SEA 统一薄入口，保留 `isDirectEntrypoint()`）
  - `xa11y-native-loader.js`（原生 `@crowecawcaw/xa11y` 动态加载隔离边界）
- **`src/contracts/`（跨进程与帧/权限契约）**：
  - `frame-contract.{js,d.ts,test.js}`
  - `host-display-contract.{js,d.ts}`
  - `request-access-contract.{js,d.ts,test.js}`
  - `broker-helper-constants.{js,d.ts}`
- **`src/broker/`（客户端运行时、协议帧与宿主生命周期管理）**：
  - `runtime.{js,d.ts,test.js}`
  - `broker-ports.{js,d.ts,test.js}`
  - `broker-protocol.js`、`broker-client.js`、`broker.{js,d.ts,test.js}`
  - `broker-server.{js,d.ts,test.js}` 及 `server/` 子模块：`server-shared.js`、`helper-installer.js`、`helper-install-lock.js`、`helper-install-bundle.test.js`、`macos-executable-archs.{js,test.js}`、`macos-managed-launch.{js,test.js}`、`macos-launchservices.native.test.js`、`helper-lifecycle.js`、`product-helper-launch.js`、`product-helper-host.js`、`mcp-server-resolver.js`
- **`src/pip/`（PiP 会话协调器、Socket 服务与 macOS AppKit Presenter）**：
  - `pip-session.{js,d.ts}`、`pip-session-node.{js,d.ts,test.js}`
  - `pip-session-validation.js`、`pip-session-coordinator.{js,test.js}`
  - `pip-session-server.{js,test.js}`、`pip-presentation-macos.{js,test.js}`
- **`src/helper/`（独立 Helper 进程运行时、平台预检、应用启动器与 xa11y Producer）**：
  - `helper-args.js`、`helper-permissions.js`、`helper-backend.js`、`helper-runtime.js`、`helper-entry.test.js`
  - `helper-credential-bootstrap.js`、`linux-helper-preflight.js`、`macos-bootstrap-channel.js`、`macos-permission-preflight.js`
  - `motion-profile.{js,d.ts,test.js}`、`foreground.e2e.test.mjs`
  - `launcher/`：`installed-app-discovery.js`、`installed-app-launcher.{js,d.ts,test.js}`
  - `producer/`：`producer-errors.js`、`producer-params.js`、`producer-tree.js`、`producer-discovery.js`、`producer-observation.js`、`producer-actions.js`、`xa11y-producer.{js,d.ts,test.js}`
- **`src/testing/` 与 `scripts/`**：
  - `src/testing/png-fixture.js`
  - `scripts/e2e-helper.mjs`、`scripts/e2e-packaged-node-repl.mjs`
- **外部引用归一化**：
  - `scripts/computer-use-identity-migration.test.mjs`、`scripts/lemon-computer-use-defaults.test.mjs`、`scripts/computer-use-plugin-builtin.test.mjs` 统一改走 `@lcode/lcode-cua/*` 公开子路径，不再深穿包内物理文件。
  - `packages/desktop/scripts/macos-cua-signing-fixture.mjs` 同步指向 `src/helper/macos-permission-preflight.js`。

## 5. Helper `1.0.6` 版本升级与验收场景

1. 更新 `packages/desktop/resources/macos-cua-helper-release.json` 为 `{ "version": "1.0.6" }`。
2. 验收清单：
   - `pnpm --dir packages/lcode-cua test`、`typecheck`、`lint` 全绿；
   - `macos-cua-helper-app.test.mjs`、`macos-cua-release-inputs.test.mjs`、`macos-cua-release-registry.test.mjs`、`windows-cua-runtime-assets.test.mjs` 及 `@lcode/services` CUA 单测全绿；
   - `node packages/desktop/scripts/macos-cua-release-inputs.mjs` 输出 `"version": "1.0.6"` 及稳定 `sourceId`；
   - `.architecture-legacy-file-limits.json` 中 `packages/lcode-cua/*` 历史超行豁免清零（`pnpm architecture:check` 0 违规）；
   - `npx knip --dependencies` 0 错误且 0 配置告警；`node scripts/licenses.mjs notices && check`、`pnpm typecheck`、`pnpm lint`、`pnpm verify:pre-push` 全部通过。
