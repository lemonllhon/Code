export {
  HELPER_ADDON_ENV,
  HELPER_CONTROL_PROTOCOL,
  WINDOWS_DEV_CONTROL_PROTOCOL,
} from "../contracts/broker-helper-constants.js";

export {
  createCuaHelperInstaller,
  defaultCuaHelperVerifierDependencies,
  resolveHelperPermissionSubjectIdentity,
} from "./server/helper-installer.js";

export {
  CuaHelperLifecycleManager,
  CuaProductHelperWorkspaceRegistry,
  queryHelperScreenRecordingPreflightViaLaunchServices,
  reapOrphanedHelpers,
  requestHelperAccessibilityPermissionViaLaunchServices,
  requestHelperScreenRecordingPermissionViaLaunchServices,
} from "./server/helper-lifecycle.js";

export {
  createCuaProductMcpServerResolver,
  isOfficialCuaPluginEnabledForWorkspace,
  isPotentialLCodeCuaAgentMcpServer,
} from "./server/mcp-server-resolver.js";

export { createProductCuaHelperHost } from "./server/product-helper-host.js";

export {
  buildHelperOpenArgs,
  buildHelperProcessArgs,
  clearCuaProductHelperAgentEnvUnavailable,
  hasCuaProductHelperAgentEnvUnavailable,
  isCuaLocalDevelopmentRuntime,
  isScreenCaptureProbeSuccess,
  markCuaProductHelperAgentEnvUnavailable,
  waitForCuaHelperStartup,
} from "./server/server-shared.js";
