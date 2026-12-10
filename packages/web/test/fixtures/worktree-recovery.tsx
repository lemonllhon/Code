import { createRoot } from "react-dom/client";
import { useState } from "react";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "@/features/conversation/timeline/V4ConversationContext.js";
import { usePreparationRepairExecutor } from "@/features/worktree/hooks/usePreparationRepairExecutor.js";
import type { SessionLease } from "@/features/conversation/transport/sessionDataLayer.js";
import {
  buildRemoteWorkspaceIdentity,
  worktreeResolvePreparationSchema,
  type WorktreeExecutionBinding,
} from "@lcode/shared";
import { DraftWorktreePreparation } from "@/features/worktree/DraftWorktreePreparation.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { usePreparationRepairStore } from "@/features/worktree/store/preparationRepairStore.js";
import { createCommandEnvelope } from "@/features/conversation/transport/commandFactory.js";
import { WorktreeFixtureProviders } from "./worktree-fixture-providers.js";
import { services as defaults, binding as base } from "./sidebar-file-tree-service.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
const origin = "/fixture/frontend";
const actual = "/fixture/worktrees/frontend";
const remote = (path: string) =>
  params.has("remote")
    ? buildRemoteWorkspaceIdentity(path, {
        kind: "ssh",
        host: "fixture.invalid",
        username: "fixture",
        port: 22,
      })
    : undefined;
const scope = remote(origin) ?? origin;
const envelope = createCommandEnvelope({
  type: "createSession",
  sessionId: null,
  payload: {
    workspaceId: scope,
    execution: { mode: "worktree", recoveryVersion: 1 },
    firstInput: { text: "original business request" },
  },
});
const now = new Date().toISOString();
let binding: WorktreeExecutionBinding = {
  ...base,
  originalWorkspacePath: origin,
  originalWorkspaceIdentity: remote(origin),
  workspacePath: actual,
  workspaceIdentity: remote(actual),
  checkoutPath: actual,
  requestId: envelope.commandId,
  status: "failed",
  environmentPolicy: params.has("managed") ? "managed" : "local",
  creationReceipt: { createdAt: now, baseCommit: base.baseCommit },
  recovery: {
    version: 1,
    issueRevision: 1,
    environmentStatus: "needsDecision",
    issue: { kind: "lockfile", message: "npm error Missing: fixture from lock file" },
  },
  error: "npm error Missing: fixture from lock file",
  preparation: {
    stage: "failed",
    activeStep: "environment",
    log: "npm ci failed\n",
    logTruncated: false,
    cancelRequested: false,
    environmentSource: "explicit",
  },
};
const calls: unknown[] = [];
let finishRepair: (() => void) | undefined;
if (!params.has("realExecutor"))
  usePreparationRepairStore.getState().register(scope, async (current) => {
    calls.push({
      action: "repair-admitted",
      path: current.workspacePath,
      policy: current.environmentPolicy,
      instructions: current.recovery?.decision?.instructions,
    });
    await new Promise<void>((resolve) => {
      finishRepair = resolve;
    });
  });
useDraftExecutionStore
  .getState()
  .begin(scope, envelope.commandId, false, { mode: "worktree" }, envelope);
useDraftExecutionStore
  .getState()
  .settle(scope, envelope.commandId, "fault.command.worktreePreparationFailed");
Object.assign(globalThis, {
  __recoveryFixture: {
    calls,
    draft: () => useDraftExecutionStore.getState().drafts[scope],
    binding: () => binding,
    completeRepair() {
      binding = {
        ...binding,
        status: "ready",
        error: undefined,
        preparation: { ...binding.preparation!, stage: "ready" },
        recovery: {
          ...binding.recovery!,
          environmentStatus: "ready",
          issue: undefined,
          decision: { ...binding.recovery!.decision!, completed: true },
        },
      };
      finishRepair?.();
    },
  },
});
const services = {
  ...defaults,
  worktreeService: {
    ...defaults.worktreeService,
    getBinding: async () => structuredClone(binding),
    async resolvePreparation(input: unknown) {
      const request = worktreeResolvePreparationSchema.parse(input);
      calls.push(request);
      if (request.issueRevision !== binding.recovery?.issueRevision)
        throw new Error("Stale decision");
      binding = {
        ...binding,
        recovery: {
          ...binding.recovery!,
          environmentStatus:
            request.action === "repair"
              ? "repairing"
              : request.action === "defer"
                ? "deferred"
                : "needsDecision",
          decision: {
            id: request.decisionId,
            action: request.action as "repair" | "defer" | "retry",
            instructions: request.instructions,
            completed: request.action === "defer",
          },
        },
      };
      return structuredClone(binding);
    },
  },
};
const uiState = { shown: [] as string[], released: 0, releaseAck: () => {}, complete: () => {} };
const listeners = new Set<() => void>();
let phase = "running";
const conversation = {
  async sendCommand(command: { commandId: string; payload: unknown }) {
    calls.push({ action: "repair-command", command });
    await new Promise<void>((resolve) => {
      uiState.releaseAck = resolve;
    });
    return {
      commandId: command.commandId,
      status: "accepted",
      result: { type: "createSession", sessionId: "held-repair" },
    };
  },
  layer: {
    acquire(sessionId: string) {
      calls.push({ action: "repair-lease", sessionId });
      return {
        sessionId,
        store: {
          getState: () => ({ status: "ready", snapshot: { control: { phase } } }),
          subscribe(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        release() {
          uiState.released++;
        },
      } as unknown as SessionLease;
    },
  },
} as unknown as V4ConversationContextValue;
uiState.complete = () => {
  phase = "completedSuccess";
  for (const listener of listeners) listener();
};
Object.assign(globalThis, { __repairScopeFixture: uiState });
function RepairScopeHarness() {
  const [path, setPath] = useState(origin);
  const [visible, setVisible] = useState<string>();
  usePreparationRepairExecutor({
    workspacePath: path,
    workspaceId: path,
    enabled: true,
    originalEnvelope: envelope,
    showRepair(lease, expected) {
      if (lease) uiState.shown.push(path);
      setVisible((previous) => (expected && previous !== expected ? previous : lease?.sessionId));
    },
  });
  return (
    <>
      <button onClick={() => setPath("/fixture/another-project")}>Switch scope</button>
      <output data-testid="repair-visible">{visible ?? "none"}</output>
      <DraftWorktreePreparation workspacePath={path} />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <WorktreeFixtureProviders services={services}>
    <main className="mx-auto max-w-2xl p-3">
      {params.has("realExecutor") ? (
        <V4ConversationContext.Provider value={conversation}>
          <RepairScopeHarness />
        </V4ConversationContext.Provider>
      ) : (
        <DraftWorktreePreparation workspacePath={origin} workspaceIdentity={remote(origin)} />
      )}
    </main>
  </WorktreeFixtureProviders>,
);
