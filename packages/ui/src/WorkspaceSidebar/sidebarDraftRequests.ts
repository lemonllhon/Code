import type { CreateTaskOptions } from "@/app-shell/types.js";
import type { SidebarExecutionSetEntry } from "@/hooks/useSidebarExecutionSets.js";
import type { SidebarWorktreeEntry } from "@/hooks/useSidebarWorktrees.js";
import {
  executionSetProjectOwner,
  executionSetRef,
  treeProjectOwner,
} from "./sidebarReferences.js";

export function worktreeDraftRequest(entry: SidebarWorktreeEntry): CreateTaskOptions {
  const { binding } = entry;
  return {
    targetWorkspace: treeProjectOwner(entry),
    createSource: "project",
    worktree: {
      bindingId: binding.id,
      bindingOwnerTaskId: binding.taskId,
      label: binding.displayName || binding.branch,
    },
  };
}

export function executionSetDraftRequest(entry: SidebarExecutionSetEntry): CreateTaskOptions {
  return {
    targetWorkspace: executionSetProjectOwner(executionSetRef(entry)),
    createSource: "project",
    executionSetId: entry.snapshot.id,
  };
}
