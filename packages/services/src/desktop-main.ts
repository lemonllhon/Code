// Main 平台装配的窄入口；只转出原实现，不创建第二套 Service/Repo owner。
export {
  setDataBaseDir,
  getConfiguredDataBaseDir,
  getDataBaseDir,
  getLCodeDataRootDir,
  getConversationWorkspaceDir,
  getAppConfigDir,
  getExportLogStageDir,
  getExportLogDir,
  getFeedbackLogArchiveDir,
  LCODE_WINDOWS_APP_INSTALL_DIR_ENV,
} from "#src/foundation/paths.js";
export { maybeThrowInjectedFsFault } from "#src/foundation/fs/fsFaultInjection.js";
export { listSSHConfigAliasesFromLocalConfig } from "#src/foundation/system/sshConfigAlias.js";
export { stageOAuthPlugin } from "#src/domains/providers/model-provider/oauthPluginPackage.js";
export { readLocalWorktreeOrigin } from "#src/domains/workspace-git/worktree/node.js";
export { createSettingService } from "#src/domains/settings/app-settings/settingService.js";
export { createCredentialService } from "#src/domains/providers/credential/credentialService.js";
export {
  readLCodeStdioTapDevState,
  setLCodeStdioTapDevEnabled,
} from "#src/domains/session/agent-host/lcodeStdioTapDevConfig.js";
export {
  createCuaHelperInstaller,
  type CuaHelperInstaller,
  type CuaHelperInstallerOptions,
} from "#src/domains/desktop-integration/cua-permission-broker/index.js";
export {
  canonicalizeCuaHelperInstallerOptions,
  normalizeCuaHelperArch,
  normalizeCuaHelperArchs,
} from "#src/domains/desktop-integration/cua-permission-broker/cuaHelperInstaller.js";
export { LCODE_CUA_BUNDLED_HELPER_APP_PATH_ENV } from "#src/domains/desktop-integration/cua-permission-broker/helperEnvironment.js";
export { createTelemetryCore } from "#src/foundation/telemetry/telemetryCore.js";
export {
  createTelemetryUserIdLoader,
  createTelemetryAuthorizationLoader,
  createTelemetryMarketingParamsLoader,
} from "#src/foundation/telemetry/credentialLoaders.js";
export { createStorageService } from "#src/domains/settings/storage/app/storageService.js";
export { createRuntimePackageCacheCleaner } from "#src/domains/runtime-environment/environment/node.js";
export { createFsStorageCleaner } from "#src/domains/settings/storage/adapters/fsCleaner.js";
export { createStorageRootsResolver } from "#src/domains/settings/storage/adapters/rootsResolver.js";
export { runStorageScan } from "#src/domains/settings/storage/adapters/inProcessScanRunner.js";
export type {
  StorageScanProgress,
  ScanRunnerPort as StorageScanRunnerPort,
} from "#src/domains/settings/storage/app/ports.js";
export { createFeedbackDiagnosticArchive } from "#src/domains/desktop-integration/feedback/feedbackLogArchive.js";
export {
  buildRuntimeProcessEnvPatch,
  captureLoginShellEnvSnapshot,
  normalizeRuntimeProcessEnv,
} from "#src/domains/runtime-environment/runtime-tools/runtimeCommandEnv.js";
