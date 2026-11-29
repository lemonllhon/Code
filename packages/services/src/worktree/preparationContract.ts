import type { RuntimeEnvironmentPolicy, WorktreeExecutionBinding } from "@lcode/shared";

export type WorktreeBinding = WorktreeExecutionBinding;
export interface WorktreeScope {
  workspacePath: string;
  workspaceIdentity?: string;
}
export interface WorktreePrepareRequest extends WorktreeScope {
  recoveryVersion?: 1;
  requestId: string;
  taskId: string;
  taskName?: string;
  environmentPolicy?: RuntimeEnvironmentPolicy;
  projectId?: string;
  baseRef?: string;
  branchName?: string;
  rootDirectory?: string;
  directoryName?: string;
  sourceFolderPaths?: string[];
  setupCommands?: string[];
  copyIgnoredPaths?: string[];
  retrySetup?: boolean;
  cancel?: boolean;
  forkSource?: WorktreeScope;
  parentBinding?: { bindingId: string; bindingOwnerTaskId?: string; parentTaskId?: string };
}
