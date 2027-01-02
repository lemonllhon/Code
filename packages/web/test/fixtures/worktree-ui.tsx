/* eslint-disable max-lines -- 工作树 UI 夹具集中维护创建、删除、命名与侧边栏重排场景，保持真实 Root hook 的状态流转路径。 */
import {
  createWorktreeCreationFixture,
  createWorktreeManagementFixture,
} from "./worktree-creation-fixture.js";
import { validateFixtureCandidate } from "./worktree-validation-fixture.js";
import { createWorktreeBranchFixture } from "./worktree-branch-deletion.js";
import { createWorktreeLifecycleFixture } from "./worktree-lifecycle-fixture.js";
import { readFixtureWorktreeCapabilities } from "./worktree-capability-read.js";
import { useEffect, useState } from "react";
import { sidebarExecutionSetFixture } from "./sidebar-execution-set-service.js";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, WorktreeBinding, WorktreeIntegration } from "@lcode/services";
import {
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type GitRepositorySummary,
  type ProjectDefinition,
} from "@lcode/shared";
import { WorktreeBadge } from "@/features/worktree/WorktreeBadge.js";
import { WorktreeFixtureProviders } from "./worktree-fixture-providers.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useActiveExecutionWorkspace } from "@/features/worktree/hooks/useActiveExecutionWorkspace.js";
import { useFileMentionProvider } from "@/features/composer/mentions/providers/fileMentionProvider.js";
import { services as sessionServices } from "./git-session-refresh-runtime.js";
import { services as layoutServices } from "./mobile-layout-data.js";
import { WorktreeWorkflowScenario } from "./worktree-ui-scenarios.js";
import { FixtureReviewPreview } from "./review-preview.js";
import { WorktreeSidebarRows } from "./worktree-sidebar-rows.js";
import { WorktreeFixturePage, fixtureGitRefresh } from "./worktree-ui-page.js";
import {
  installForkPreparationFixture,
  beginFixtureDraftExecution,
} from "./worktree-fork-preparation.js";
import { createReviewWorkspaceFixture } from "./review-workspace-service.js";
import { installWorktreeManagementAudit } from "./worktree-management-audit.js";
import "@/styles/index.css";

const origin = "/fixture/repo";
const actual = "/fixture/worktrees/task";
let settings: AppSettings = {
  defaultSessionExecutionMode: "local",
  autoOpenGitCommitReview: true,
  projectExecutionPreferences: { other: { executionMode: "worktree" } },
};
if (new URLSearchParams(location.search).has("legacyReview")) {
  settings.autoGenerateGitCommitMessage = true;
  settings.autoOpenGitCommitReview = false;
  settings.projectExecutionPreferences![origin] = { autoOpenGitCommitReview: "enabled" };
}
if (new URLSearchParams(location.search).has("managedProject"))
  settings.projectExecutionPreferences![origin] = { environmentPolicy: "managed" };
if (new URLSearchParams(location.search).has("legacySetup")) {
  settings.projectExecutionPreferences![origin] = {
    setupCommands: ["pnpm install", "pnpm build"],
    copyIgnoredPaths: ["cache/data"],
    validationCommands: ["pnpm test"],
  };
}
const remoteMixedIdentity = buildRemoteWorkspaceIdentity(origin, {
  kind: "ssh",
  host: "remote.example.invalid",
  username: "dev",
  port: 22,
});
if (new URLSearchParams(location.search).has("remoteMixedDraft")) {
  const remoteMixedProject: ProjectDefinition = {
    id: "remote-mixed-draft",
    name: "Remote Mixed Draft",
    revision: 1,
    workspaceIdentity: remoteMixedIdentity,
    primaryFolderPath: origin,
    sourceFolderPaths: [origin],
    primaryMemberId: "remote-origin",
    members: [
      {
        id: "remote-origin",
        path: origin,
        label: "Remote Repo",
        role: "",
        description: "",
        enabled: true,
        source: {
          kind: "remote",
          deviceId: "device-remote",
          workspaceIdentity: remoteMixedIdentity,
        },
      },
      {
        id: "local-extra",
        path: "E:/local-only/repo",
        label: "Local Extra",
        role: "",
        description: "",
        enabled: true,
        source: { kind: "local" },
      },
    ],
  };
  settings.localProjects = [remoteMixedProject];
  settings.projectDefinitions = { version: 1, projects: [remoteMixedProject] };
}
const binding: WorktreeBinding = {
  id: "binding",
  taskId: "orphan",
  requestId: "request",
  originalWorkspacePath: origin,
  workspacePath: actual,
  repositoryRoot: origin,
  commonDirectory: origin + "/.git",
  checkoutPath: actual,
  branch: "worktree/task",
  baseCommit: "base",
  targetBranch: "L-GO",
  sourceFolderPaths: [actual, actual + "/tools"],
  status: "ready",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const calls: { method: string; params: unknown }[] = [];
if (new URLSearchParams(location.search).has("missingCheckout")) {
  binding.status = "missing";
  binding.health = { kind: "missing", message: "Checkout removed outside LCode" };
} else if (new URLSearchParams(location.search).has("switchedCheckout")) {
  binding.status = "missing";
  binding.health = { kind: "branch-changed", message: "Worktree branch changed" };
}
const creationService = createWorktreeCreationFixture(binding, calls);
const candidate = "c".repeat(40);
const createFixtureIntegration = (): WorktreeIntegration => ({
  id: "operation",
  bindingId: binding.id,
  requestId: "merge",
  sourceHead: "s".repeat(40),
  targetHead: "t".repeat(40),
  mergeBase: "b".repeat(40),
  targetBranch: "L-GO",
  targetPath: origin,
  checkoutPath: "/fixture/integration",
  candidateHead: candidate,
  status: "awaiting-review",
  conflictPaths: [],
  diff: "+ feature",
  validationCommands: ["fixture-check"],
  validationResults: [],
  createdAt: "now",
  updatedAt: "now",
});
let operation: WorktreeIntegration | null = new URLSearchParams(location.search).has("seedReview")
  ? createFixtureIntegration()
  : null;
if (operation) binding.latestIntegrationId = operation.id;
const heldReads = new Map<string, Set<(failed: boolean) => void>>();
const fixture = {
  calls,
  failSave: false,
  holdSave: false,
  releaseSave: () => {},
  failBranches: false,
  failList: false,
  failArchive: false,
  holdArchive: false,
  releaseArchive: () => {},
  sessionMissing: false,
  holdList: false,
  releaseList: () => {},
  setListMode: "ready" as "ready" | "empty" | "failed" | "archived",
  holdSetList: false,
  releaseSetList: () => {},
  archiveSet: async () => {},
  holdReadFor: null as string | null,
  pendingReads: (sessionId: string) => heldReads.get(sessionId)?.size ?? 0,
  releaseReads: (sessionId: string, failed: boolean) => {
    const pending = heldReads.get(sessionId);
    heldReads.delete(sessionId);
    for (const release of pending ?? []) release(failed);
  },
  supported: !new URLSearchParams(location.search).has("unsupportedCapabilities"),
  failPublication: false,
  failRemote: true,
  failIntegration: false,
  failValidation: false,
  conflicted: false,
  conflictCount: 1,
  ignoredCount: 0,
  targetHead: candidate,
  operation: () => operation,
  chooseScope: (_identity?: string) => {},
  chooseTask: (_task: string | null) => {},
  hideDraft: () => {},
  openSettings: (_action?: "create" | "delete") => {},
  settings: () => settings,
  remoteMixedIdentity,
  refreshSettings: async () => {},
  setRemoteMixedLocalMemberEnabled: async (enabled: boolean) => {
    const project = settings.projectDefinitions?.projects[0];
    if (!project?.members) return;
    const updated: ProjectDefinition = {
      ...project,
      revision: (project.revision ?? 0) + 1,
      members: project.members.map((member) =>
        member.id === "local-extra" ? { ...member, enabled } : member,
      ),
    };
    settings = {
      ...settings,
      localProjects: [updated],
      projectDefinitions: { version: 1, projects: [updated] },
    };
    await fixture.refreshSettings();
  },
  chooseDraft: (intent: { mode?: "local" | "worktree"; baseRef?: string }) =>
    useDraftExecutionStore.getState().choose(origin, intent),
  resetDraft: () => useDraftExecutionStore.getState().reset(origin),
  externalMode: (mode: "local" | "worktree") => {
    settings.projectExecutionPreferences![origin] = {
      ...settings.projectExecutionPreferences![origin],
      executionMode: mode,
    };
  },
  begin: (scope = origin) => beginFixtureDraftExecution(scope),
  fail: (scope = origin) =>
    useDraftExecutionStore
      .getState()
      .settle(scope, "same-request", "fault.command.worktreePreparationFailed"),
  draft: (scope = origin) => useDraftExecutionStore.getState().drafts[scope],
  invalidate: () => useWorktreeLifecycleStore.getState().invalidate(origin),
};
Object.assign(window, { __worktreeFixture: fixture });
const services = {
  lcodeAgentService: { ...layoutServices.lcodeAgentService, ...sessionServices.lcodeAgentService },
  settingService: {
    get: async () => structuredClone(settings),
    update: async (patch: Partial<AppSettings>) => {
      calls.push({ method: "settings.update", params: patch });
      if (fixture.holdSave)
        await new Promise<void>((resolve) => {
          fixture.releaseSave = resolve;
        });
      if (fixture.failSave) throw new Error("fixture-save-failed");
      const preferences = { ...settings.projectExecutionPreferences };
      for (const [key, value] of Object.entries(patch.projectExecutionPreferences ?? {}))
        preferences[key] = { ...preferences[key], ...value };
      settings = { ...settings, ...patch, projectExecutionPreferences: preferences };
    },
  },
  gitService: {
    ...createReviewWorkspaceFixture(),
    refresh: async ({ workspacePath }: { workspacePath: string }) =>
      fixtureGitRefresh(workspacePath),
    getDiff: async ({ path }: { path: string }) => {
      calls.push({ method: "diff", params: { path } });
      return {
        path,
        availability: "patch",
        patch: "+fixture",
        beforeContent: "",
        afterContent: "fixture",
      };
    },
    getPublishState: async (params: unknown) => {
      calls.push({ method: "publishState", params });
      return {
        headCommitHash: fixture.targetHead,
        branchName: "L-GO",
        indexFingerprint: "index",
        worktreeFingerprint: "files",
      };
    },
    listRemotes: async (params: unknown) => {
      calls.push({ method: "remotes", params });
      return {
        remotes: [
          { name: "origin", url: "fixture-origin" },
          { name: "backup", url: "fixture-backup" },
        ],
      };
    },
    listTags: async () => ({ tags: [], unsupportedTags: [] }),
    push: async (params: { remote: string }) => {
      calls.push({ method: "push", params });
      if (params.remote === "backup" && fixture.failRemote)
        throw new Error("fixture-remote-offline");
      return {};
    },
    ...createWorktreeBranchFixture(
      calls,
      () => fixture.failBranches,
      () => ({
        name: binding.branch,
        checkoutPath: ["archived", "deleted"].includes(binding.status)
          ? null
          : binding.checkoutPath,
        deleted: binding.status === "deleted",
      }),
    ),
    switchBranch: async (params: { targetBranchName: string }) => {
      calls.push({ method: "switchBranch", params });
      const didChange = summary.branchName !== params.targetBranchName;
      summary.branchName = params.targetBranchName;
      notifySummaryChange();
      return {
        ok: true,
        action: "switch",
        branchName: params.targetBranchName,
        didChange,
        created: false,
        summary: { ...summary },
        issues: [],
      };
    },
    createBranchAndSwitch: async (params: { branchName: string }) => {
      calls.push({ method: "createBranchAndSwitch", params });
      summary.branchName = params.branchName;
      notifySummaryChange();
      return {
        ok: true,
        action: "create",
        branchName: params.branchName,
        didChange: true,
        created: true,
        summary: { ...summary },
        issues: [],
      };
    },
  },
  worktreeService: {
    ...creationService,
    ...createWorktreeManagementFixture(calls),
    getIntegration: async () => structuredClone(operation),
    integrate: async (params: {
      requestId: string;
      sourceCommits?: { review?: { id: string; groupId: string } }[];
    }) => {
      calls.push({ method: "integrate", params });
      if (fixture.failIntegration) throw new Error("fixture-integration-unavailable");
      binding.latestIntegrationId = "operation";
      operation = createFixtureIntegration();
      if (fixture.conflicted) {
        operation.status = "conflicted";
        operation.conflictPaths =
          fixture.conflictCount === 1
            ? ["file.txt"]
            : Array.from({ length: fixture.conflictCount }, (_, i) => `file-${i}.txt`);
        operation.candidateHead = undefined;
      }
      if (params.sourceCommits)
        operation.sourceReceipts = params.sourceCommits.map((command) => ({
          reviewId: command.review!.id,
          groupId: command.review!.groupId,
          commitHash: candidate,
        }));
      return structuredClone(operation);
    },
    continueIntegration: async (params: { cancel?: boolean }) => {
      calls.push({ method: "continueIntegration", params });
      if (params.cancel) {
        operation!.status = "cancelled";
        return structuredClone(operation);
      }
      operation = validateFixtureCandidate(operation!, candidate, fixture.failValidation);
      return structuredClone(operation);
    },
    publishIntegration: async (params: unknown) => {
      calls.push({ method: "publishIntegration", params });
      operation!.status = fixture.failPublication ? "publishing" : "published";
      if (fixture.failPublication) throw new Error("fixture-publication-response-lost");
      return structuredClone(operation);
    },
    getCapabilities: async (params: { workspacePath: string; workspaceIdentity?: string }) => {
      calls.push({ method: "capabilities", params });
      return readFixtureWorktreeCapabilities(params, fixture.supported);
    },
    prepare: async (params: unknown) => {
      calls.push({ method: "prepare", params });
      throw new Error("UI must not prepare");
    },
    list: async (params: unknown) => {
      calls.push({ method: "list", params });
      if (fixture.holdList)
        await new Promise<void>((resolve) => {
          fixture.releaseList = resolve;
        });
      if (fixture.failList) throw new Error("fixture-list-failed");
      const externalAttached = new URLSearchParams(location.search).has("attachedExternal")
        ? [
            {
              ...structuredClone(binding),
              id: "external-binding",
              taskId: undefined,
              ownerRef: { kind: "worktree" as const, worktreeId: "ext" },
              external: true,
              branch: "external",
              checkoutPath: "/fixture/other-worktree",
              workspacePath: "/fixture/other-worktree",
            },
          ]
        : [];
      return binding.status === "deleted"
        ? externalAttached
        : [structuredClone(binding), ...externalAttached];
    },
    getBinding: async (params: { taskId?: string }) =>
      params.taskId === "local" ? null : structuredClone(binding),
    ...createWorktreeLifecycleFixture(calls, binding, () => fixture),
  },
  lcodeSessionService: {
    readSession: async ({ sessionId }: { sessionId: string }) => {
      if (fixture.holdReadFor === sessionId) {
        // 夹具要等目标会话实际进入读取再释放，避免同一请求被其它读覆盖。
        const failed = await new Promise<boolean>((resolve) => {
          const pending = heldReads.get(sessionId) ?? new Set();
          pending.add(resolve);
          heldReads.set(sessionId, pending);
        });
        if (failed) throw new Error("fixture-read-failed");
      }
      return {
        session: {
          workspace:
            sessionId === "local"
              ? { workspacePath: origin }
              : {
                  workspacePath: actual,
                  executionBindingId: binding.id,
                  originWorkspacePath: origin,
                },
        },
      };
    },
  },
  fileService: {
    searchWorkspaceFiles: async (params: unknown) => {
      calls.push({ method: "fileSearch", params });
      return [];
    },
  },
} as unknown as IServiceAccessor;
if (new URLSearchParams(location.search).has("executionSets")) {
  const entry = sidebarExecutionSetFixture(origin, undefined, calls);
  const first = entry.snapshot();
  fixture.archiveSet = async () => {
    await entry.service.archive({
      workspacePath: origin,
      executionSetId: first.id,
      operationId: "archive-from-outside",
    });
  };
  settings.projectDefinitions = {
    version: 1,
    projects: [
      {
        id: "project",
        name: "Fixture project",
        primaryFolderPath: origin,
        sourceFolderPaths: [origin, "/fixture/backend"],
      },
    ],
  };
  services.projectExecutionSetService = {
    ...entry.service,
    list: async (request) => {
      calls.push({ method: "sets.list", params: request });
      if (fixture.holdSetList && !request.workspaceIdentity)
        await new Promise<void>((resolve) => {
          fixture.releaseSetList = resolve;
        });
      if (fixture.setListMode === "failed") throw new Error("fixture-set-list-failed");
      if (fixture.setListMode === "empty" || request.workspaceIdentity) return [];
      if (fixture.setListMode === "archived") return [{ ...first, status: "archived" }];
      return [
        first,
        { ...first, id: "c".repeat(32), name: "Second set" },
        { ...first, id: "d".repeat(32), name: "Archived set", status: "archived" },
        {
          ...first,
          id: "e".repeat(32),
          name: "Other project",
          projectContext: { ...first.projectContext, projectId: "other" },
        },
      ];
    },
  };
}
installForkPreparationFixture(services, calls, binding);
services.lcodeTaskService.getTaskMeta = async () =>
  fixture.sessionMissing
    ? null
    : ({ taskId: binding.taskId } as Awaited<
        ReturnType<typeof services.lcodeTaskService.getTaskMeta>
      >);
const summaryListeners = new Set<() => void>();
const notifySummaryChange = () => {
  for (const listener of summaryListeners) listener();
};
const summary: GitRepositorySummary = {
  workspacePath: origin,
  repoRoot: origin,
  workspaceInRepoPath: ".",
  autoRefreshWatchPaths: [],
  branchName: "L-GO",
  trackingBranchName: null,
  headRefType: "branch",
  ahead: 0,
  behind: 0,
  isDirty: false,
  isGitAvailable: true,
  isRepository: true,
};

function FileSearch({
  workspacePath,
  roots,
}: {
  workspacePath: string;
  roots?: readonly string[];
}) {
  useFileMentionProvider(workspacePath, undefined, "", true, "empty", "Files", 8, roots);
  return (
    <button type="button" data-testid="file-entry" data-workspace={workspacePath}>
      Files
    </button>
  );
}
function ActiveExecution() {
  const [task, setTask] = useState<string | null>("local");
  fixture.chooseTask = setTask;
  const execution = useActiveExecutionWorkspace(origin, undefined, task);
  return (
    <section>
      <WorktreeBadge bindingId={execution.binding?.id} />
      <output data-testid="actual-location">
        {execution.pending ? "pending" : (execution.workspace?.workspacePath ?? "unavailable")}
      </output>
      {execution.workspace ? (
        <FileSearch
          workspacePath={execution.workspace.workspacePath}
          roots={execution.binding?.sourceFolderPaths}
        />
      ) : null}
      {execution.error ? <p role="alert">{execution.error}</p> : null}
    </section>
  );
}
installWorktreeManagementAudit(services, binding, settings, calls);
function Fixture() {
  const [gitSummary, setGitSummary] = useState<GitRepositorySummary>(() => ({ ...summary }));
  useEffect(() => {
    const sync = () => setGitSummary({ ...summary });
    summaryListeners.add(sync);
    return () => {
      summaryListeners.delete(sync);
    };
  }, []);
  return (
    <WorktreeFixturePage workspacePath={origin} gitSummary={gitSummary} controller={fixture}>
      <ActiveExecution />
    </WorktreeFixturePage>
  );
}
createRoot(document.getElementById("root")!).render(
  <WorktreeFixtureProviders services={services}>
    <FixtureReviewPreview />
    {new URLSearchParams(location.search).has("scenario") ? (
      <WorktreeWorkflowScenario
        mode={new URLSearchParams(location.search).get("scenario")!}
        onResolve={async (operationId) => {
          calls.push({ method: "resolveWithAI", params: { operationId } });
          operation!.status = "awaiting-review";
          operation!.candidateHead = candidate;
          operation!.conflictPaths = [];
        }}
      />
    ) : new URLSearchParams(location.search).has("sidebar") ? (
      <WorktreeSidebarRows />
    ) : (
      <Fixture />
    )}
  </WorktreeFixtureProviders>,
);
