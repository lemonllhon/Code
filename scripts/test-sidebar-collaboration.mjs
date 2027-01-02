import { spawn } from "node:child_process";
import { resolve } from "node:path";

const backend = [
  "packages/services/src/domains/workspace-git/project-execution-set/executionSet.integration.test.ts",
  "packages/services/src/domains/workspace-git/project-execution-set/executionSetRecovery.integration.test.ts",
  "packages/services/src/domains/workspace-git/project-execution-set/executionSetPublication.integration.test.ts",
  "packages/services/src/domains/workspace-git/project-execution-set/executionSetProjectSync.integration.test.ts",
  "packages/services/src/domains/settings/app-settings/projectMutations.test.ts",
  "packages/services/src/domains/settings/app-settings/projectLifecycle.test.ts",
  "packages/services/src/domains/settings/app-settings/projectCustomRole.test.ts",
  "packages/services/src/domains/settings/app-settings/projectSettingsRead.test.ts",
  "packages/services/src/domains/workspace-git/sidebar-organization/organization.test.ts",
  "packages/services/src/domains/workspace-git/sidebar-organization/organization-capacity.test.ts",
  "packages/services/src/domains/workspace-git/sidebar-organization/organization-noop.test.ts",
  "packages/services/src/domains/session/agent-host/projectContextScope.test.ts",
  "packages/services/src/domains/session/agent-host/taskDeletionLock.test.ts",
  "packages/services/src/domains/session/agent-host/taskCleanupRefusal.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/task-session-cleanup.test.ts",
  "packages/services/src/projectTaskLockBoundary.test.ts",
  "packages/ui/src/features/sidebar/hooks/workspaceTaskLockProjection.test.ts",
  "packages/ui/src/features/conversation/transport/windowControllerTaskListDelta.test.ts",
  "packages/services/src/domains/workspace-git/worktree/worktreeOwnedBinding.integration.test.ts",
  "packages/shared/src/domains/workspace-git/projectContext.test.ts",
  "packages/ui/src/features/sidebar/model/sidebarOrganization.test.ts",
  "packages/ui/src/features/sidebar/tree/sidebarFocusProjection.test.ts",
  "packages/ui/src/features/sidebar/tree/projectRemovalPolicy.test.ts",
  "packages/ui/src/features/sidebar/hooks/projectDeletionServices.test.ts",
  "packages/ui/src/features/worktree/model/worktreeManagementProjects.test.ts",
  "scripts/sidebar-project-context-admission.test.ts",
  "scripts/sidebar-execution-set-protocol.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/project-filesystem-mcp.test.ts",
  "apps/lcode-cli/packages/core/src/runtime/methods/turn-project-context.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/worktree-execution.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/sidebar-fork.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/resource-release-close.test.ts",
];
const browser = [
  "composer-project-menu",
  "mixed-project-menu",
  "mixed-project-reopen",
  "sidebar-organization",
  "sidebar-organization-transactions",
  "sidebar-section-dialogs",
  "sidebar-creation-recovery",
  "sidebar-operation-outcomes",
  "sidebar-direct-actions",
  "sidebar-organization-readiness",
  "sidebar-source-errors",
  "sidebar-organize-position",
  "sidebar-focus",
  "worktree-sidebar-menus",
  "sidebar-context-menu-review",
  "project-delete-archive",
  "project-sidebar-removal",
  "sidebar-project-editing",
  "sidebar-project-owners",
  "remote-workspace-catalog",
  "project-form-details",
  "project-editor-close",
  "project-folders",
  "sidebar-collaboration-completion",
  "sidebar-execution-sets",
  "sidebar-execution-set-sync",
  "worktree-management-projects",
].map((name) => `packages/web/test/${name}.test.mjs`);
async function run(args, env = {}) {
  const child = spawn(process.execPath, args, {
    cwd: resolve("."),
    windowsHide: true,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
  if (code) process.exit(code);
}
await run(["--import", "tsx", "--test", ...backend], {
  TSX_TSCONFIG_PATH: resolve("packages/ui/tsconfig.json"),
});
if (process.argv.includes("--ui")) await run(["--test", "--test-concurrency=1", ...browser]);
