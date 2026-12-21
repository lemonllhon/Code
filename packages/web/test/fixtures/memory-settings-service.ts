import type {
  IMemoryService,
  IServiceAccessor,
  ProjectMemoryWorkspaceSummary,
} from "@lcode/services";
import type { AppSettings, IPlatformService, ProjectMemoryGovernanceSnapshot } from "@lcode/shared";

type Location = Parameters<IMemoryService["changeStorageLocation"]>[0]["location"];
const projectLabel = "local-project-with-a-long-worktree-name";
const profileCatalog: ProjectMemoryWorkspaceSummary = {
  id: "profile-project",
  label: projectLabel,
  storageLocation: "profile",
  memoryRoot: "/fixture/user-profile/cli/memories/projects/project/memory",
  updatedAt: 1780000000000,
  files: [
    {
      name: "MEMORY.md",
      path: "/fixture/user-profile/cli/memories/projects/project/memory/MEMORY.md",
      kind: "index",
      size: 14,
      updatedAt: 1780000000000,
    },
    {
      name: "agent-execution-environment.md",
      path: "/fixture/user-profile/cli/memories/projects/project/memory/agent-execution-environment.md",
      kind: "item",
      size: 128,
      updatedAt: 1780000000000,
    },
  ],
};
const projectCatalog: ProjectMemoryWorkspaceSummary = {
  ...profileCatalog,
  id: "workspace-project",
  storageLocation: "workspace",
  memoryRoot: "/fixture/local project with spaces/.lcode/memory",
  files: [
    {
      ...profileCatalog.files[0]!,
      path: "/fixture/local project with spaces/.lcode/memory/MEMORY.md",
    },
    {
      ...profileCatalog.files[1]!,
      path: "/fixture/local project with spaces/.lcode/memory/agent-execution-environment.md",
    },
  ],
};
const worktreeLabel = "local-project / lcode/task-memory-worktree";
const worktreeProfileCatalog: ProjectMemoryWorkspaceSummary = {
  ...profileCatalog,
  id: "worktree-profile",
  label: worktreeLabel,
  memoryRoot: "/fixture/user-profile/cli/memories/projects/checkout-hash/memory",
  files: [
    {
      ...profileCatalog.files[0]!,
      path: "/fixture/user-profile/cli/memories/projects/checkout-hash/memory/MEMORY.md",
    },
  ],
};
const worktreeWorkspaceCatalog: ProjectMemoryWorkspaceSummary = {
  ...worktreeProfileCatalog,
  id: "worktree-workspace",
  storageLocation: "workspace",
  memoryRoot: "/fixture/custom worktrees/checkout/.lcode/memory",
  files: [
    {
      ...profileCatalog.files[0]!,
      path: "/fixture/custom worktrees/checkout/.lcode/memory/MEMORY.md",
    },
  ],
};
const fixtureOptions = new URLSearchParams(window.location.search);
const includeWorktreeCatalog = fixtureOptions.has("worktree-memory");
let snapshot = {
  location: "profile" as Location,
  revision: 0,
  enabled: true,
  observationEnabled: true,
  calls: 0,
  reads: 0,
  settingsReads: 0,
  syncs: 0,
  pending: false,
  pendingRead: false,
  projectCopied: false,
  catalog: "ready" as "ready" | "empty" | "error",
};
let lockedFiles = ["agent-execution-environment.md"];
let rejectedEntries: ProjectMemoryGovernanceSnapshot["rejected"] = [
  {
    id: "rej-1",
    text: "Never downgrade the database schema",
    normalized: "never downgrade the database schema",
    workspaceKey: "scope:root",
    createdAt: 1780000000000,
  },
];
let lastConsolidation: ProjectMemoryGovernanceSnapshot["lastConsolidation"] = {
  id: "cons-1",
  createdAt: 1780000000000,
  operationCount: 1,
};
let held = false;
let failure = false;
let syncFailure = false;
let savedReadFailure = false;
let holdNextRead = false;
let releaseRead: (() => void) | undefined;
let releasePending: (() => void) | undefined;
const listeners = new Set<() => void>();
const settingsListeners = new Set<() => void>();
function emit(patch: Partial<typeof snapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}
const settingService = {
  get: async () => {
    emit({ settingsReads: snapshot.settingsReads + 1 });
    if (savedReadFailure && snapshot.location === "workspace")
      throw new Error("Fixture saved settings cannot be read");
    const captured = {
      memoryEnabled: snapshot.enabled,
      memoryObservationEnabled: snapshot.observationEnabled,
      memoryStorageLocation: snapshot.location,
      memoryStorageRevision: snapshot.revision,
    } as AppSettings;
    if (holdNextRead) {
      holdNextRead = false;
      emit({ pendingRead: true });
      await new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      emit({ pendingRead: false });
    }
    return captured;
  },
  update: async (patch: Partial<AppSettings>) => {
    emit({
      enabled: patch.memoryEnabled ?? snapshot.enabled,
      observationEnabled: patch.memoryObservationEnabled ?? snapshot.observationEnabled,
      location: patch.memoryStorageLocation ?? snapshot.location,
      revision: patch.memoryStorageRevision ?? snapshot.revision,
    });
  },
};
const memoryService: IMemoryService = {
  listProjectMemories: async () => {
    emit({ reads: snapshot.reads + 1 });
    if (snapshot.catalog === "error") throw new Error("Fixture catalog unavailable");
    if (snapshot.catalog === "empty") return [];
    const catalog = snapshot.projectCopied ? [profileCatalog, projectCatalog] : [profileCatalog];
    return includeWorktreeCatalog
      ? [...catalog, worktreeProfileCatalog, worktreeWorkspaceCatalog]
      : catalog;
  },
  readProjectMemoryFile: async ({ fileName }) => ({
    content:
      fileName === "agent-execution-environment.md"
        ? "---\ntype: project\ndescription: Agent execution daemon routing\n---\n\nTier-0 built-ins run in lcode-execd."
        : "# Memory Index\n\n- [agent-execution-environment.md](agent-execution-environment.md)",
    updatedAt: 1780000000000,
  }),
  getWorkspaceGovernance: async () => ({
    lockedFiles: [...lockedFiles],
    rejected: [...rejectedEntries],
    lastConsolidation,
    recall: {
      recallTurns7d: 4,
      recallTurns30d: 12,
      injectedCount7d: 7,
      injectedCount30d: 21,
      verifiedPassed7d: 2,
      verifiedFailed7d: 0,
      feedbackRelevant30d: 3,
      feedbackNegative30d: 0,
      dailyRecalls7d: [
        { day: "2026-12-13", turns: 0, injected: 0 },
        { day: "2026-12-14", turns: 1, injected: 1 },
        { day: "2026-12-15", turns: 0, injected: 0 },
        { day: "2026-12-16", turns: 1, injected: 2 },
        { day: "2026-12-17", turns: 1, injected: 2 },
        { day: "2026-12-18", turns: 1, injected: 2 },
        { day: "2026-12-19", turns: 0, injected: 0 },
      ],
      perFile: {
        "agent-execution-environment.md": {
          fileName: "agent-execution-environment.md",
          recalls7d: 4,
          recalls30d: 12,
        },
      },
    },
  }),
  setMemoryLocked: async ({ fileName, locked }) => {
    const next = new Set(lockedFiles);
    if (locked) next.add(fileName);
    else next.delete(fileName);
    lockedFiles = [...next];
    return { lockedFiles: [...lockedFiles] };
  },
  rejectMemoryEntry: async ({ text, fileName }) => {
    rejectedEntries = [
      {
        id: `rej-${rejectedEntries.length + 1}`,
        text,
        normalized: text.toLowerCase(),
        ...(fileName ? { fileName } : {}),
        workspaceKey: "scope:root",
        createdAt: 1780000000000,
      },
      ...rejectedEntries,
    ];
    return { rejected: [...rejectedEntries] };
  },
  removeRejectedMemory: async ({ id }) => {
    rejectedEntries = rejectedEntries.filter((entry) => entry.id !== id);
    return { rejected: [...rejectedEntries] };
  },
  undoLastConsolidation: async () => {
    const count = lastConsolidation?.operationCount ?? 0;
    lastConsolidation = undefined;
    return { undoneCount: count, skippedCount: 0, skippedFiles: [] };
  },
  changeStorageLocation: async ({ location }) => {
    emit({ calls: snapshot.calls + 1, pending: true });
    try {
      if (held)
        await new Promise<void>((resolve) => {
          releasePending = resolve;
        });
      if (failure) {
        failure = false;
        throw new Error("Fixture copy exceeds its safety budget");
      }
      const copiedCount = location === "workspace" && !snapshot.projectCopied ? 1 : 0;
      emit({ projectCopied: snapshot.projectCopied || location === "workspace" });
      await settingService.update({
        memoryStorageLocation: location,
        memoryStorageRevision: snapshot.revision + (location === snapshot.location ? 0 : 1),
      });
      return {
        location,
        copiedCount,
        conflictCount: 1,
        ...(fixtureOptions.has("restricted-memory") && location === "workspace"
          ? { fallbackCount: 2, unavailableCount: 1 }
          : {}),
      };
    } finally {
      emit({ pending: false });
    }
  },
};
export const memoryFixture = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot: () => snapshot,
  setHeld: (value: boolean) => {
    held = value;
  },
  failNext: () => {
    failure = true;
  },
  failSync: () => {
    syncFailure = true;
  },
  failSavedReads: () => {
    savedReadFailure = true;
  },
  resumeReads: () => {
    savedReadFailure = false;
  },
  holdRead: () => {
    holdNextRead = true;
  },
  releaseRead: () => {
    releaseRead?.();
    releaseRead = undefined;
  },
  release: () => {
    releasePending?.();
    releasePending = undefined;
  },
  setCatalog: (catalog: typeof snapshot.catalog) => emit({ catalog }),
  externalLocation: (location: Location) => {
    emit({ location, revision: snapshot.revision + (location === snapshot.location ? 0 : 1) });
    settingsListeners.forEach((listener) => listener());
  },
  commitOtherWindowLocation: (location: Location) => {
    emit({ location, revision: snapshot.revision + (location === snapshot.location ? 0 : 1) });
  },
  notifySettingsChanged: () => {
    settingsListeners.forEach((listener) => listener());
  },
  memoryService,
  services: { memoryService, settingService } as IServiceAccessor,
  platform: {
    getInstalledEditors: async () => [],
    onSettingsChanged: (listener: () => void) => {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
    syncAppSettings: () => {
      emit({ syncs: snapshot.syncs + 1 });
      if (syncFailure) {
        syncFailure = false;
        throw new Error("Fixture postcommit broadcast failed");
      }
      settingsListeners.forEach((listener) => listener());
    },
  } as unknown as IPlatformService,
  setEnabled: async (memoryEnabled: boolean) => settingService.update({ memoryEnabled }),
};
