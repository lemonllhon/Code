import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionDataLayer } from "@/v4/sessionDataLayer.js";
import type { ConversationTransport } from "@/v4/transport.js";
import {
  acquireWorkspaceConnection,
  evictWorkspaceConnection,
  expediteIdleWorkspaceReclaim,
  type WorkspaceConnectionAgentService,
} from "@/v4/workspaceConnectionRegistry.js";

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

function App() {
  const [open, setOpen] = useState(() => !new URLSearchParams(location.search).has("leasesOnly"));
  const [requests, setRequests] = useState<number>();
  const [leasesOpen, setLeasesOpen] = useState(false);
  const [idleKeys, setIdleKeys] = useState("");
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
      <output data-testid="idle-suggestions">{idleKeys}</output>
      {leasesOpen && <WorkspaceLeases />}
      {open && <ConversationPane />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
