import type { IServiceAccessor, WorktreeBinding } from "@lcode/services";
import { sidebarExecutionSetFixture } from "./sidebar-execution-set-service.js";

export function projectMemberWorktreeFixture(services: IServiceAccessor) {
  const source = "/fixture/repo";
  const fixture = sidebarExecutionSetFixture(source, undefined, [], 2, "initial");
  const primary = fixture.snapshot();
  const secondary = { ...primary, id: "c".repeat(32), name: "另一个工作集" };
  const independent: WorktreeBinding = {
    ...fixture.bindings()[0]!,
    id: "9".repeat(32),
    ownerRef: { kind: "worktree", worktreeId: "payments" },
    branch: "feature/payments",
    displayName: "支付工作树",
    checkoutPath: "/fixture/trees/payments",
    workspacePath: "/fixture/trees/payments",
  };
  const managed: WorktreeBinding = {
    ...independent,
    id: "8".repeat(32),
    ownerRef: { kind: "worktree", worktreeId: "managed" },
    displayName: "托管工作树",
    environmentPolicy: "managed",
  };
  return {
    projectExecutionSetService: {
      ...fixture.service,
      capabilities: async () =>
        ({ protocolVersion: 1, multiRepository: true, memberWorktreeChoices: true }) as const,
      list: async ({ workspacePath }: { workspacePath: string }) =>
        workspacePath === source ? [primary, secondary] : [],
    },
    worktreeService: {
      ...services.worktreeService!,
      list: async ({ workspacePath }: { workspacePath: string }) =>
        workspacePath === source ? [independent, managed, fixture.bindings()[0]!] : [],
    },
    gitService: {
      ...services.gitService,
      getRepositorySummary: async ({ workspacePath }: { workspacePath: string }) => ({
        workspacePath,
        isRepository: workspacePath === source,
        isGitAvailable: true,
        repoRoot: source,
        workspaceInRepoPath: "",
        autoRefreshWatchPaths: [],
        branchName: "main",
        trackingBranchName: null,
        headRefType: "branch" as const,
        ahead: 0,
        behind: 0,
        isDirty: false,
      }),
      getLocalBranches: async () => ({
        headRefType: "branch" as const,
        currentBranchName: "main",
        branches: [
          {
            name: "main",
            isCurrent: true,
            upstreamName: null,
            commitHash: null,
            commitTimestampMs: null,
          },
        ],
      }),
    },
  };
}
