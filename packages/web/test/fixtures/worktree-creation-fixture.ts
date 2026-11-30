import type { WorktreeBinding } from "@lcode/services";
import {
  DEFAULT_WORKTREE_MANAGEMENT_SETTINGS,
  type WorktreeManagementSettings,
} from "@lcode/shared";

export function createWorktreeManagementFixture(calls: { method: string; params: unknown }[]) {
  let settings: WorktreeManagementSettings = {
    ...DEFAULT_WORKTREE_MANAGEMENT_SETTINGS,
    ...JSON.parse(localStorage.getItem("worktree-fixture-management") || "{}"),
  };
  return {
    getManagementSettings: async () => structuredClone(settings),
    updateManagementSettings: async (patch: Partial<WorktreeManagementSettings>) => {
      calls.push({ method: "updateManagementSettings", params: patch });
      settings = { ...settings, ...patch };
      localStorage.setItem("worktree-fixture-management", JSON.stringify(settings));
      return structuredClone(settings);
    },
  };
}
export function createWorktreeCreationFixture(
  binding: WorktreeBinding,
  calls: { method: string; params: unknown }[],
) {
  if (new URLSearchParams(location.search).has("memberReuse")) {
    binding.taskId = undefined;
    binding.ownerRef = {
      kind: "executionSet",
      executionSetId: "a".repeat(32),
      repositoryId: "b".repeat(32),
    };
  }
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
      externalWorktrees: [
        {
          path: new URLSearchParams(location.search).has("reuseExternal")
            ? "/fixture/other-worktree"
            : "/fixture/external",
          branch: "external",
        },
      ],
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
        ...(params.expectedBranch ? { id: "external-binding", branch: params.expectedBranch } : {}),
        taskId: undefined,
        ownerRef: { kind: "worktree", worktreeId: params.requestId },
        status: "ready",
        external: true,
        checkoutPath: params.checkoutPath,
      };
    },
  };
}
