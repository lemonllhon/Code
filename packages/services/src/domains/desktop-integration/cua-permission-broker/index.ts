// Thin re-export shim — the broker server (51 files, formerly under
// services/src/cua-permission-broker/) has been consolidated into
// @lcode/lcode-cua as part of the single-package merge. This file preserves
// the existing `#src/cua-permission-broker/index.js` import site for the
// services internal callers (node.ts, accessor.ts, etc.) so they keep
// compiling without per-file edits.
//
// Why two layers:
//   - `@lcode/lcode-cua/broker/server` (51 server files) — broker server +
//     Helper install/launch/verify/reaper + native seam + electron backend +
//     MCP injection + host orchestration + the cuaPermissionService types.
//   - `@lcode/lcode-cua/broker` (protocol) — brokerProtocol / helperErrors /
//     helperHealth / helperConstants / socketPath / brokerAuth / types / ports.
//
// Both barrels re-export the ax-types symbols (AxAppPayload, AxReadOnlySource,
// etc.) — server via axReadOnly.ts, protocol via types.ts. A bare
// `export * from both` triggers TS2308 (member already exported). We avoid the
// collision by re-exporting ONLY the protocol symbols services actually
// consumes (the env-var constants + helper identity argv constants + helper
// error class + auth/socket helpers). Everything else stays reachable through
// the server barrel's flat re-export.

// Server barrel (flat). Pulls in everything reachable from the 51 server files
// (brokerServer, cuaHelperHost, electronNativeBackend, mcpBrokerInjection,
// cuaProductMcpResolver, helperAppBundle, etc.)
// plus the ax-types re-export via axReadOnly.
export * from "@lcode/lcode-cua/broker/server";

// Services 自己拥有 permission-service descriptor value，并复用 producer ports type。
export {
  ICuaPermissionService,
  isCuaPermissionStatusAvailable,
  shouldRunCuaScreenCaptureProbe,
} from "./cuaPermissionService.js";
export type {
  CuaAssistantCapabilities,
  CuaConfirmedTargetReadResult,
  CuaPermissionState,
  CuaPermissionStatus,
  CuaPermissionStatusUnavailable,
  CuaPermissionStatusResult,
  CuaPermissionStatusQueryOptions,
  CuaPermissionRestartResult,
  CuaPermissionRestartOptions,
  CuaTargetWindowListResult,
  CuaTargetWindowSummary,
} from "./cuaPermissionService.js";

// Protocol-layer symbols consumed by @lcode/services (node.ts / windowsCuaDevHelperHost.ts).
export {
  BROKER_GENERATION_ENV,
  BROKER_SOCKET_ENV,
  BROKER_UNAVAILABLE_ENV,
  callBrokerMethod,
  CuaHelperError,
  isCuaHelperError,
  mintBrokerSocketPath,
  resolveBrokerSocketPath,
} from "@lcode/lcode-cua/broker";
export type { CuaHelperErrorCode } from "@lcode/lcode-cua/broker";

export { WindowsCuaHelperHost } from "./windowsCuaDevHelperHost.js";
export type {
  ManagedCuaProductHelperHost,
  WindowsCuaChild,
  WindowsCuaChildProcessAdapter,
  WindowsCuaHelperHostOptions,
} from "./windowsCuaDevHelperHost.js";

export { createCuaPipSessionService } from "./cuaPipSessionService.js";
export { ICuaPipSessionService } from "./cuaPipSession.js";
export type { CuaPipPresentationCredentials } from "./cuaPipSessionService.js";
export type { CuaPipSessionService } from "./cuaPipSession.js";
