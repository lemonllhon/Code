import type { WorktreeGitPort } from "../nodeTypes.js";
import type {
  CheckoutLease,
  WorktreeBinding,
  WorktreeIntegration,
  WorktreeSnapshot,
  WorktreeRuntimePorts,
  WorktreeCommandRunner,
} from "../contract.js";

export interface WorktreeStore {
  key(value: string): string;
  checkout(id: string, checkoutRoot?: string, checkoutName?: string): string;
  defaultCheckout(id: string): Promise<string>;
  allocateCheckout(
    id: string,
    repositoryRoot: string,
    commonDirectory: string,
    options?: {
      rootDirectory?: string;
      directoryName?: string;
      workspacePath?: string;
      workspaceIdentity?: string;
      previewOnly?: boolean;
    },
  ): Promise<{ checkoutPath: string; checkoutRoot?: string; checkoutName?: string }>;
  getManagementSettings(
    scope?: import("../contract.js").WorktreeScope,
  ): Promise<import("@lcode/shared").WorktreeManagementSettings>;
  updateManagementSettings(
    patch: Partial<import("@lcode/shared").WorktreeManagementSettings>,
    scope?: import("../contract.js").WorktreeScope,
  ): Promise<import("@lcode/shared").WorktreeManagementSettings>;
  lock<T>(key: string, action: () => Promise<T>): Promise<T>;
  readBinding(id: string): Promise<WorktreeBinding | null>;
  saveBinding(binding: WorktreeBinding): Promise<void>;
  readPreparationPlan(
    id: string,
  ): Promise<import("../ownedBindingContract.js").WorktreePreparationRequest | null>;
  savePreparationPlan(
    id: string,
    plan: import("../ownedBindingContract.js").WorktreePreparationRequest,
  ): Promise<void>;
  readPreparationRequest(scope: string, requestId: string): Promise<string | null>;
  savePreparationRequest(scope: string, requestId: string, bindingId: string): Promise<void>;
  isPreparationCancelled(id: string): Promise<boolean>;
  cancelPreparation(id: string): Promise<void>;
  getPreparationCancellationGeneration?(id: string): Promise<number>;
  resumePreparation?(id: string): Promise<number>;
  listBindings(): Promise<WorktreeBinding[]>;
  findExecutionBinding(
    scope: import("../contract.js").WorktreeScope,
    resource?: "file-watch",
  ): Promise<WorktreeBinding | null>;
  readOperation(id: string): Promise<WorktreeIntegration | null>;
  saveOperation(operation: WorktreeIntegration): Promise<void>;
  assertManagedPath(path: string, options?: { allowMissing?: true }): Promise<void>;
  removeCheckout(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readAlias(id: string): Promise<WorktreeSessionAlias | null>;
  saveAlias(alias: WorktreeSessionAlias): Promise<void>;
  listAliases(): Promise<WorktreeSessionAlias[]>;
}
export interface WorktreeSessionAlias {
  id: string;
  taskId: string;
  parentTaskId?: string;
  bindingId: string;
  originalKey: string;
  executionKey: string;
}
export interface WorktreeGit extends WorktreeGitPort {
  canonicalDirectory?(path: string): Promise<string>;
  command(
    cwd: string,
    args: string[],
    extra?: { stdin?: string; env?: Record<string, string> },
  ): Promise<string>;
  inspect(
    path: string,
  ): Promise<{ root: string; commonDirectory: string; head: string; branch: string }>;
  listWorktrees(root: string): Promise<Array<{ path: string; branch?: string }>>;
  resolveTarget(root: string, branch: string): Promise<{ head: string; path?: string }>;
  registered(root: string, path: string): Promise<boolean>;
  assertIdle(path: string, intent?: "remove"): Promise<void>;
  snapshot(
    binding: WorktreeBinding,
    acknowledgeIgnored: boolean,
    includeIgnored?: boolean,
  ): Promise<WorktreeSnapshot>;
  restoreFiles(binding: WorktreeBinding): Promise<void>;
  matchesSnapshot(binding: WorktreeBinding, checkIgnored?: boolean): Promise<boolean>;
}
export interface WorktreeContext extends WorktreeRuntimePorts {
  memberReuse?: import("../contract.js").WorktreeMemberReuse;
  transientRetryWait?: import("../nodeTypes.js").WorktreeTransientRetryWait;
  collectDiscardSessions?: (binding: WorktreeBinding) => Promise<string[]>;
  discardSessions?: (
    binding: WorktreeBinding,
    sessionIds: string[],
    writer: CheckoutLease,
  ) => Promise<void>;
  commitSource?: (
    request: import("@lcode/shared").GitCommitRequest,
  ) => Promise<import("@lcode/shared").GitCommitResult>;
  store: WorktreeStore;
  git: WorktreeGit;
  fault(point: string): Promise<void>;
  runSetup: WorktreeCommandRunner;
  declarationDigest(checkout: string): Promise<string>;
  detectSetup(checkout: string): Promise<string[]>;
  detectValidation(checkout: string): Promise<string[]>;
  copyIgnoredFiles(source: string, checkout: string, paths: string[]): Promise<void>;
}
