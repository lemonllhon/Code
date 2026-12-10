import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionDataLayer } from "@/features/conversation/transport/sessionDataLayer.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";
import {
  acquireWorkspaceConnection,
  evictWorkspaceConnection,
  expediteIdleWorkspaceReclaim,
  type WorkspaceConnectionAgentService,
} from "@/features/conversation/transport/workspaceConnectionRegistry.js";
import { useColdWorkspacePrewarmSettled } from "@/features/composer/core/coldWorkspacePrewarmGate.js";

const listeners = new Set<(state: "unavailable" | "available") => void>();
let subscribed = 0;
const transport = {
  async subscribe() {
    subscribed++;
    return { ack: { subscriptionId: `sub-${subscribed}`, mode: "snapshot", logEpoch: "fixture" } };
  },
  activate() {},
  async unsubscribe() {},
  onFrame: () => () => {},
  onAssemblyFault: () => () => {},
  onRuntimeRestart: () => () => {},
  onRuntimeLifecycle(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
} satisfies Partial<ConversationTransport>;
const layer = new SessionDataLayer({ transport: transport as ConversationTransport });
const idleSuggestions: string[] = [];
const idleAgent = {
  onDynamicConversationFrame: () => () => ({ dispose() {} }),
  async releaseIdleWorkspace({ workspaceIdentity, workspacePath }) {
    idleSuggestions.push(workspaceIdentity ?? workspacePath);
    return true;
  },
} satisfies Partial<WorkspaceConnectionAgentService>;

function WorkspaceLeases() {
  useEffect(() => {
    const local = acquireWorkspaceConnection(
      { workspacePath: "/fixture/workspace", workspaceIdentity: "fixture-local" },
      idleAgent as WorkspaceConnectionAgentService,
    );
    const remote = acquireWorkspaceConnection(
      {
        workspacePath: "/fixture/workspace",
        workspaceIdentity: "fixture-remote",
        remoteSessionId: "fixture-remote-session",
      },
      idleAgent as WorkspaceConnectionAgentService,
    );
    return () => {
      local.release();
      remote.release();
    };
  }, []);
  return <output data-testid="workspace-lease">active</output>;
}

function ConversationPane() {
  const [subscription, setSubscription] = useState("");
  useEffect(() => {
    const lease = layer.acquire("session");
    const unsubscribe = lease.store.subscribe(() => {
      setSubscription(lease.store.getState().subscriptionId ?? "");
    });
    return () => {
      unsubscribe();
      lease.release();
    };
  }, []);
  return <output data-testid="subscription">{subscription}</output>;
}

function ColdPrewarmProbe({ workspaceKey }: { workspaceKey: string }) {
  const settled = useColdWorkspacePrewarmSettled({
    workspaceKey,
    immediate: false,
  });
  return <output data-testid="cold-prewarm-state">{`${workspaceKey}:${settled}`}</output>;
}

function App() {
  const [open, setOpen] = useState(() => !new URLSearchParams(location.search).has("leasesOnly"));
  const [requests, setRequests] = useState<number>();
  const [leasesOpen, setLeasesOpen] = useState(false);
  const [idleKeys, setIdleKeys] = useState("");
  const [probeWorkspace, setProbeWorkspace] = useState("boot-ws");
  return (
    <>
      <button
        onClick={() => {
          if (open) listeners.forEach((listener) => listener("unavailable"));
          setOpen(!open);
        }}
      >
        {open ? "Close project" : "Open project"}
      </button>
      <button onClick={() => setRequests(subscribed)}>Count subscriptions</button>
      <output data-testid="requests">{requests}</output>
      <button onClick={() => setLeasesOpen(!leasesOpen)}>
        {leasesOpen ? "Leave workspaces" : "Return to workspaces"}
      </button>
      <button onClick={() => setIdleKeys(idleSuggestions.join(","))}>List idle suggestions</button>
      <button
        onClick={() => {
          expediteIdleWorkspaceReclaim({
            workspacePath: "/fixture/workspace",
            workspaceIdentity: "fixture-local",
          });
          expediteIdleWorkspaceReclaim({
            workspacePath: "/fixture/workspace",
            workspaceIdentity: "fixture-remote",
            remoteSessionId: "fixture-remote-session",
          });
        }}
      >
        Expedite idle reclaim
      </button>
      <button
        onClick={() =>
          evictWorkspaceConnection({
            workspacePath: "/fixture/workspace",
            workspaceIdentity: "fixture-local",
          })
        }
      >
        Evict local connection
      </button>
      <button
        onClick={() => {
          for (const id of ["warm-1", "warm-2", "warm-3", "warm-4"]) {
            const lease = acquireWorkspaceConnection(
              { workspacePath: `/fixture/${id}`, workspaceIdentity: id },
              idleAgent as WorkspaceConnectionAgentService,
            );
            lease.release();
          }
        }}
      >
        Cycle four warm workspaces
      </button>
      <button onClick={() => setProbeWorkspace("sweep-a")}>Switch sweep-a</button>
      <button onClick={() => setProbeWorkspace("sweep-b")}>Switch sweep-b</button>
      <output data-testid="idle-suggestions">{idleKeys}</output>
      <ColdPrewarmProbe workspaceKey={probeWorkspace} />
      {leasesOpen && <WorkspaceLeases />}
      {open && <ConversationPane />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
