import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CancellationToken } from "@lcode/rpc";
import { appSettingsSchema, type IPlatformService } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useComposerPrediction } from "@/features/composer/hooks/useComposerPrediction.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { LexicalChatInput } from "@/features/composer/LexicalChatInput.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import "@lcode/ui/styles.css";

let enabled = true;
let release: (() => void) | undefined;
const bridge = {
  calls: 0,
  settled: 0,
  aborted: 0,
  requests: [] as Array<{ trigger?: "auto" | "manual"; boundaryMessageId?: string }>,
  submits: [] as string[],
  drafts: [] as string[],
  held: false,
  nextText: "补充断线重连的回归验证",
  failNext: false,
};
Object.assign(window, { __prediction: bridge });
const listeners = new Set<() => void>();
const services = {
  settingService: {
    get: async () => appSettingsSchema.parse({ composerPredictionsEnabled: enabled }),
    update: async (patch: { composerPredictionsEnabled?: boolean }) => {
      enabled = patch.composerPredictionsEnabled ?? enabled;
    },
  },
  lcodeAgentService: {
    generateWorkspaceText: async (
      params: { composerPrediction?: { trigger?: "auto" | "manual"; boundaryMessageId?: string } },
      token?: CancellationToken,
    ) => {
      bridge.calls++;
      bridge.requests.push({
        trigger: params.composerPrediction?.trigger,
        boundaryMessageId: params.composerPrediction?.boundaryMessageId,
      });
      const subscription = token?.onCancellationRequested(() => {
        bridge.aborted++;
      });
      try {
        if (bridge.held) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        if (bridge.failNext) {
          bridge.failNext = false;
          bridge.settled++;
          throw new Error("Fixture prediction failure");
        }
        const text = bridge.nextText;
        bridge.nextText = "补充断线重连的回归验证";
        bridge.settled++;
        return { text, finishReason: "stop" };
      } finally {
        subscription?.dispose();
      }
    },
  },
} as unknown as IServiceAccessor;
const platform = {
  onSettingsChanged: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  syncAppSettings: () => listeners.forEach((listener) => listener()),
} as unknown as IPlatformService;

function Fixture() {
  const [phase, setPhase] = useState(
    new URLSearchParams(location.search).has("recovery") ? "completedSuccess" : "running",
  );
  const [liveUpdate, setLiveUpdate] = useState(true);
  const [round, setRound] = useState(1);
  const [session, setSession] = useState("session-one");
  const [workspace, setWorkspace] = useState("/fixture-workspace");
  const [text, setText] = useState("");
  const [active, setActive] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [subagentRunning, setSubagentRunning] = useState(false);
  const { settings, update } = useSettings();
  const snapshot = useMemo(
    () =>
      ({
        sessionId: session,
        control: { phase, canStop: phase === "running" },
        config: { modelSelection: { providerId: "fixture", modelId: "model" } },
        queue: { items: blocked ? [{}] : [] },
        pendingInteractions: [],
        pendingCommands: [],
        backgroundWorks: [],
        subagents: { running: subagentRunning ? [{ sessionId: "child-subagent" }] : [] },
        goal: null,
        rows: {
          window: [
            {
              kind: "turnHeader",
              turnId: `turn-${round}`,
              origin: "userInput",
              executionKind: "agent",
              state: phase,
            },
            {
              kind: "assistantText",
              turnId: `turn-${round}`,
              entityId: `assistant-${round}`,
              state: phase === "running" ? "streaming" : "complete",
              text: "Fixed.",
            },
          ],
        },
      }) as unknown as ConversationSnapshot,
    [blocked, phase, round, session, subagentRunning],
  );
  const prediction = useComposerPrediction({
    liveUpdate,
    workspacePath: workspace,
    sessionId: session,
    snapshot,
    active,
    hasDraft: text.length > 0,
  });
  return (
    <main className="min-h-dvh bg-background p-4 text-ui-base text-foreground" data-fixture-ready>
      <div className="mb-4 flex flex-wrap gap-2">
        <button
          onClick={() => {
            setLiveUpdate(true);
            setRound((value) => value + 1);
            setPhase("running");
          }}
          data-testid="start"
        >
          Start
        </button>
        <button onClick={() => setPhase("completedSuccess")} data-testid="complete">
          Complete
        </button>
        <button
          data-testid="recover"
          onClick={() => {
            setLiveUpdate(false);
            setPhase("completedSuccess");
          }}
        >
          Recovery snapshot
        </button>
        <button
          onClick={() => {
            bridge.held = !bridge.held;
          }}
          data-testid="hold"
        >
          Hold
        </button>
        <button onClick={() => release?.()} data-testid="release">
          Release
        </button>
        <button
          onClick={() =>
            setSession((value) => (value === "session-one" ? "session-two" : "session-one"))
          }
          data-testid="switch-session"
        >
          Session
        </button>
        <button
          onClick={() =>
            setWorkspace((value) =>
              value === "/fixture-workspace" ? "/other-workspace" : "/fixture-workspace",
            )
          }
          data-testid="switch-workspace"
        >
          Workspace
        </button>
        <button onClick={() => setActive((value) => !value)} data-testid="active">
          Active
        </button>
        <button onClick={() => setBlocked((value) => !value)} data-testid="queue">
          Queue
        </button>
        <button
          onClick={() => setSubagentRunning((value) => !value)}
          data-testid="subagent-running"
        >
          Subagent: {String(subagentRunning)}
        </button>
        <button
          onClick={() =>
            void update({ composerPredictionsEnabled: !settings?.composerPredictionsEnabled })
          }
          data-testid="setting"
        >
          Setting: {String(settings?.composerPredictionsEnabled)}
        </button>
      </div>
      <div className="relative max-w-xl rounded-lg border border-border p-3">
        <LexicalChatInput
          workspacePath={workspace}
          taskId={session}
          inputTestId="prediction-editor"
          placeholder="输入消息"
          enableMentionPanel={false}
          enableSlashPanel={false}
          prediction={prediction}
          onChange={(value) => {
            setText(value);
            bridge.drafts.push(value);
          }}
          onSubmit={(value) => {
            bridge.submits.push(value);
            return false;
          }}
        />
      </div>
      <output data-testid="draft">{text}</output>
      <button type="button" data-testid="after-editor">
        After editor
      </button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <TabStoreProvider>
        <LCodeIntlProvider initialLocale="zh-CN">
          <Fixture />
        </LCodeIntlProvider>
      </TabStoreProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
