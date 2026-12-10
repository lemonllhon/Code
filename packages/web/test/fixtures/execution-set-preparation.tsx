import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { buildRemoteWorkspaceIdentity, type ExecutionSetSnapshot } from "@lcode/shared";
import { createCommandEnvelope } from "@/features/conversation/transport/commandFactory.js";
import type { IServiceAccessor } from "@lcode/services";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { useLCodeStore } from "@/shared/store/StoreProvider.js";
import { DraftExecutionSetPreparation } from "@/features/worktree/DraftExecutionSetPreparation.js";
import { Button } from "@/components/ui/button.js";
import { WorktreeFixtureProviders } from "./worktree-fixture-providers.js";
import { sidebarExecutionSetFixture } from "./sidebar-execution-set-service.js";
import { services as defaults } from "./sidebar-file-tree-service.js";
import "@/styles/index.css";

const origin = "/fixture/react-frontend";
const identity = buildRemoteWorkspaceIdentity(origin, {
  kind: "ssh",
  host: "fixture.invalid",
  username: "fixture",
  port: 22,
});
const calls: { method: string; params: unknown }[] = [];
const listeners = new Set<(snapshot: ExecutionSetSnapshot) => void>();
const entries = [undefined, identity].map((workspaceIdentity) => {
  const base = sidebarExecutionSetFixture(origin, workspaceIdentity, calls);
  const envelope = createCommandEnvelope({
    type: "createSession",
    sessionId: null,
    payload: {
      workspaceId: origin,
      execution: { mode: "worktree", collaboration: true },
      firstInput: { text: "Frontend collaboration" },
    },
  });
  const snapshot: ExecutionSetSnapshot = {
    ...base.snapshot(),
    requestId: envelope.commandId,
    status: "failed",
    sessions: [],
    error: `${origin}: Worktree setup failed: npm ci`,
    repositories: base.snapshot().repositories.map((repo, index) => ({
      ...repo,
      bindingId: undefined,
      status: index ? "planned" : "failed",
      error: index ? undefined : "Worktree setup failed: npm ci",
    })),
  };
  const binding = {
    ...base.bindings()[0]!,
    status: "failed" as const,
    preparation: {
      stage: "failed" as const,
      activeStep: "environment" as const,
      log: `$ npm ci\nnpm error code ERESOLVE\nnpm error ${workspaceIdentity ? "remote" : "local"} dependency conflict\n${"long-diagnostic-".repeat(30)}\nExit code: 1\n`,
      logTruncated: true,
      cancelRequested: false,
      environmentSource: "detected" as const,
    },
  };
  const scope = workspaceIdentity || origin;
  useDraftExecutionStore
    .getState()
    .begin(scope, envelope.commandId, false, { mode: "worktree" }, envelope);
  useDraftExecutionStore.getState().settle(scope, envelope.commandId, snapshot.error);
  return { snapshot, binding, scope };
});
let held: (() => void) | undefined;
const control = {
  calls,
  failRead: false,
  holdNext: false,
  release() {
    held?.();
    held = undefined;
  },
  publish(index: number) {
    const entry = entries[index]!;
    entry.snapshot = { ...entry.snapshot, revision: entry.snapshot.revision + 1 };
    entry.binding.preparation.log += "updated preparation output\n";
    listeners.forEach((listener) => listener(structuredClone(entry.snapshot)));
  },
  retryRevision: () => useDraftExecutionStore.getState().drafts[origin]?.retryRevision ?? 0,
};
const select = (request: { workspacePath: string; workspaceIdentity?: string }) => {
  const entry = entries.find(
    (value) => value.scope === (request.workspaceIdentity?.trim() || request.workspacePath),
  );
  if (!entry) throw new Error("Unexpected fixture scope");
  return entry;
};
const service: NonNullable<IServiceAccessor["projectExecutionSetService"]> = {
  ...sidebarExecutionSetFixture(origin, undefined, calls).service,
  list: async (request) => [structuredClone(select(request).snapshot)],
  bindings: async (request) => {
    calls.push({ method: "bindings", params: request });
    const entry = select(request);
    if (request.executionSetId !== entry.snapshot.id) throw new Error("Wrong set");
    const result = entry.snapshot.repositories.map((repository, index) => ({
      repositoryId: repository.id,
      binding: index ? null : structuredClone(entry.binding),
    }));
    if (control.holdNext) {
      control.holdNext = false;
      await new Promise<void>((resolve) => {
        held = resolve;
      });
    }
    if (control.failRead) throw new Error("Fixture Host disconnected");
    return result;
  },
  onDidChange: (listener) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  },
};
Object.assign(globalThis, { __executionSetPreparation: control });
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", !params.has("english"));
document.documentElement.classList.add(
  params.has("english") ? "theme-zai-light" : "theme-zai-dark",
);
function PreparationFixture() {
  const [remote, setRemote] = useState(params.has("remote"));
  const setTheme = useLCodeStore((state) => state.setTheme);
  useEffect(() => {
    setTheme(params.has("english") ? "zai-light" : "zai-dark");
  }, [setTheme]);
  return (
    <main className="mx-auto max-w-3xl space-y-3 p-3">
      <Button onClick={() => setRemote((value) => !value)}>Switch scope</Button>
      <DraftExecutionSetPreparation
        workspacePath={origin}
        workspaceIdentity={remote ? identity : undefined}
      />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <WorktreeFixtureProviders services={{ ...defaults, projectExecutionSetService: service }}>
    <PreparationFixture />
  </WorktreeFixtureProviders>,
);
