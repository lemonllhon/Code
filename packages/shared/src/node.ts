/**
 * Node-only shared utilities.
 *
 * This subpath must not be imported by renderer/browser bundles.
 */
export {
  prepareWindowsJobObject,
  attachProcessToWindowsJobObject,
  type PreparedWindowsJobObject,
  type WindowsJobObjectController,
} from "./node/windowsJobObject.js";
export { acquireFileLock } from "./node/atomicFileLock.js";
export {
  allowsLocalRpcRequest,
  createRpcHostProofVerifier,
  isRpcLoopbackHost,
  RPC_HOST_PROOF_HEADER,
  takeRpcHostSecret,
} from "./node/rpcHostAuthorization.js";
export * from "./node/instructionFiles.js";
export {
  cleanupDiagnosticFiles,
  createDailyDiagnosticQueue,
  formatLocalDiagnosticDay,
  type DiagnosticCleanupResult,
} from "./node/dailyDiagnosticRetention.js";
export {
  watchFileInvalidation,
  type FileInvalidationWatch,
} from "./node/fileInvalidationWatcher.js";
export {
  prepareLCodeCredentialStore,
  type LCodeCredentialCipher,
  type LCodeCredentialStoreOptions,
} from "./node/lcodeCredentialStore.js";
export {
  runtimeMemoryBudget,
  createRuntimeMemoryBudget,
  readRuntimeMemorySnapshot,
  withRuntimeHeapLimit,
  RuntimeMemoryBudgetError,
  resolveRuntimeHeapMb,
  RUNTIME_MEMORY_SYSTEM_HEADROOM_BYTES,
  runtimeMemoryHeadroom,
  type RuntimeMemoryDecision,
} from "./node/runtimeMemoryBudget.js";
export { createBoundedWorker, type BoundedWorkerOptions } from "./node/boundedWorker.js";
export {
  recordRuntimeMemoryCost,
  collectRuntimeMemorySample,
  parseRuntimeMemorySample,
  installRuntimeMemoryTelemetry,
  RUNTIME_MEMORY_SAMPLE_PREFIX,
  type RuntimeMemorySample,
} from "./node/runtimeMemoryTelemetry.js";
export {
  resolveProjectMemoryRoot,
  prepareProjectMemoryStorage,
  ProjectMemoryStorageError,
  type ProjectMemoryStorageLocation,
  type ProjectMemoryStorageInput,
} from "./projectMemoryStorage.js";
export {
  migrateDirCopyStyle,
  migrateDirCopyStyleSync,
  migrateHomeBrandDataRootSync,
  migrateWorkspaceBrandDirsSync,
  migrateHomeBrandDataRoot,
  migrateWorkspaceBrandDirs,
  HOME_DATA_DIR,
  LEGACY_HOME_DATA_DIR,
  WORKSPACE_PLUGIN_DIR,
  LEGACY_WORKSPACE_PLUGIN_DIR,
  type BrandDataMigrationSummary,
  type BrandDirMigrationOutcome,
  type BrandDirMigrationStatus,
} from "./node/brandDataMigration.js";
export { scanOfficialPluginCacheRoots } from "./node/officialPluginCache.js";
export { withProviderMutationBarrier } from "./node/providerMutationBarrier.js";
export {
  migrateUserSubagentMarkdown,
  migrateSubagentStateFile,
} from "./node/subagentMarkdownMigration.js";
export {
  atomicWritePrivateTextFile,
  backupCorruptFile,
  withFileLock,
  tryWithFileLockSync,
  type SharedFileLockOptions,
} from "./node/privateFilePersistence.js";
export {
  createNodeSelfResourceSampler,
  NODE_SELF_RESOURCE_SAMPLE_INTERVAL_MS,
  type NodeSelfResourceSampler,
  type NodeSelfResourceSamplerOptions,
} from "./node/nodeSelfResourceTelemetry.js";
