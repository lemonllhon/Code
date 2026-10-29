import type { WorktreeBinding } from "@lcode/services";
export function createWorktreeCreationFixture(
  binding: WorktreeBinding,
  calls: { method: string; params: unknown }[],
) {
  if (new URLSearchParams(location.search).has("independentReady")) {
    binding.ownerRef = { kind: "worktree", worktreeId: "standalone" };
    binding.taskId = undefined;
  }
  if (new URLSearchParams(location.search).has("restoreInterrupted")) {
    binding.status = "restoring";
    binding.error = "fixture-restore-interrupted";
    binding.restoration = { requestId: "original-restore" };
  }
  if (new URLSearchParams(location.search).has("creationInterrupted")) {
    binding.status = "failed";
    binding.ownerRef = { kind: "worktree", worktreeId: "original-create" };
    binding.taskId = undefined;
    binding.error = "fixture-setup-failed";
    binding.creationRequest = {
      workspacePath: binding.originalWorkspacePath,
      requestId: "original-create",
      setupCommands: ["fixture command"],
    };
  }

  return {
    getCreationOptions: async () => ({
      refs: [{ ref: "refs/tags/v1", label: "v1", kind: "tag" }],
      externalWorktrees: [{ path: "/fixture/external", branch: "external" }],
      defaultRoot: "/fixture/trees",
    }),
    createWorkspace: async (params: import("@lcode/shared").WorktreeCreateRequest) => {
      calls.push({ method: "createWorkspace", params });
      Object.assign(binding, {
        taskId: undefined,
        error: undefined,
        ownerRef: { kind: "worktree", worktreeId: params.requestId },
        status: "ready",
        branch: params.branchName ?? binding.branch,
        checkoutPath: params.directoryName
          ? `${params.rootDirectory}/${params.directoryName}`
          : binding.checkoutPath,
      });
      return structuredClone(binding);
    },
    attachWorkspace: async (params: import("@lcode/shared").WorktreeAttachRequest) => {
      calls.push({ method: "attachWorkspace", params });
      return {
        ...binding,
        taskId: undefined,
        ownerRef: { kind: "worktree", worktreeId: params.requestId },
        status: "ready",
        external: true,
        checkoutPath: params.checkoutPath,
      };
    },
  };
}
