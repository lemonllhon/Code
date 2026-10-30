# server ESM bundle 的 CJS 依赖外置

## 已确认事实

2026-10-29 23:21 的托管环境 `dev:web`（环境 `52f06ff0…`，worktree checkout `c5a76c40…`）在代际 1 启动失败：

- 服务收据 `exitCode: 1`，`error: "service startup did not verify every listening address"`，从 `15:21:57.612Z` 到 `15:22:30.763Z`，正好落在 30 秒启动预算上；
- 在同一 checkout 按托管环境变量复现，Vite 在 `+2.15s` 就绪，`@lcode/server` 在 `+3.38s` 打印
  `Error: Dynamic require of "events" is not supported`，栈指向 `socks/build/client/socksclient.js`；
- tsup watch 的 `onSuccess` 子进程崩溃后 watch 进程仍存活，`concurrently -k` 不会退出，监督者只能等 30 秒超时后整树回收并记为 `unhealthy`。

根因：`@lcode/provider-node` 静态导入 CJS 包 `socks@2.8.10`，而 `@lcode/provider-node` 随 `@lcode/services` 被内联进 `@lcode/server` 的 ESM bundle；`socks` 未在 `SERVER_HTTP_EXTERNAL_DEPENDENCIES` 中，esbuild 内联后触发动态 `require("events")`。这与既有的 `node-forge`、`yazl`、`yauzl` 属于同一类问题。

## 规则与所有权

- `packages/server/tsup.config.ts` 的 `SERVER_HTTP_EXTERNAL_DEPENDENCIES` 是 server ESM bundle 外置策略的唯一所有者。
- 被 `noExternal` 内联的 workspace 包所依赖的 CJS-only 包必须加入该列表；外置后由 Node 原生从 `node_modules` 加载，不改变调用方代码。
- 托管服务监督者只负责启动预算、端口验证与进程树回收；它不解释子进程崩溃，收据也不持久化原始 stdout/stderr（既有隐私边界，本次不改变）。
- 不改变端口分配、环境准备、命令准入、owner/lease 或服务监督语义。

## 验收

1. 回归测试用真实 `tsup.config.ts` 构建 server bundle，并以托管开发环境变量启动 `entry-http`，必须打印监听 URL；任何 CJS 依赖被内联导致的 `Dynamic require` 会让测试在启动阶段失败。
2. `socks` 外置后，`dev:web` 在干净 checkout 中能同时验证 `LCODE_SERVER_PORT` 与 `LCODE_WEB_PORT`。
3. 既有 server 测试、`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm fmt:check` 通过。
4. 不改变 remote CJS bundle 的内联策略（`build-remote.ts` 自有配置）。

## 边界与后续

- 收据仍只显示 `unhealthy`；排查此类失败需要在同一 checkout 内按托管环境变量手动复现，拿到真实崩溃栈后再判断是应用启动崩溃还是环境/端口问题。
- 回归测试只覆盖 server bundle 的加载路径，不替代打包产物的实机验证。
