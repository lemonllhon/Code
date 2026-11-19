import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionDataLayer } from "@/v4/sessionDataLayer.js";
import type { ConversationTransport } from "@/v4/transport.js";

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
  const [open, setOpen] = useState(true);
  const [requests, setRequests] = useState<number>();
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
      {open && <ConversationPane />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
