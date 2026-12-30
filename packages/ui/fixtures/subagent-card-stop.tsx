import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { ConversationStatusPanel } from "@/features/conversation/timeline/ConversationStatusPanel.js";
import { useSessionWorkStop } from "@/features/conversation/timeline/useSessionWorkStop.js";
import "@lcode/ui/styles.css";

const query = new URLSearchParams(location.search);
const initial = [47, 48, 49, 50].map((id) => ({
  agentId: "agent-" + id,
  stopAttempt: id === 50 ? undefined : "attempt-" + id,
  childSessionId: "child-" + id,
  title: "Task #" + id,
  subagentType: id === 48 ? "subagent" : "review",
  status: "running" as const,
}));
function Fixture() {
  const [rows, setRows] = useState(initial);
  const [actions, setActions] = useState<string[]>([]);
  const [reply, setReply] = useState<((accepted: boolean) => void) | null>(null);
  const dispatch = useCallback<Parameters<typeof useSessionWorkStop>[0]>(
    (type, payload, sessionId) => {
      setActions((prev) => [...prev, JSON.stringify({ type, payload, sessionId })]);
      return new Promise((resolve) =>
        setReply(
          () => (accepted: boolean) => resolve({ status: accepted ? "accepted" : "rejected" }),
        ),
      );
    },
    [],
  );
  const { onStopSubagentAttempt } = useSessionWorkStop(dispatch, "parent", !query.has("readonly"));
  function record(action: string) {
    setActions((prev) => [...prev, action]);
  }
  return (
    <>
      <section className="relative min-h-72">
        <ConversationStatusPanel
          workspacePath="/fixture"
          parentSessionId="parent"
          runningSubagents={rows}
          agentSectionOpen
          summaryPanelVariantOverride="panel"
          onOpenSubagentSession={({ childSessionId }) => record("open:" + childSessionId)}
          onStopSubagentAttempt={onStopSubagentAttempt}
        />
      </section>
      <output>{JSON.stringify(actions)}</output>
      <button onClick={() => reply?.(false)}>Reject ACK</button>
      <button onClick={() => reply?.(true)}>Accept ACK</button>
      <button onClick={() => setRows((prev) => prev.filter((row) => row.agentId !== "agent-47"))}>
        Publish terminal
      </button>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale={query.has("zh") ? "zh-CN" : "en-US"}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </LCodeIntlProvider>,
);
