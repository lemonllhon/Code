import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IBroadcastService } from "@lcode/services";
import type { AgentSummary } from "@lcode/shared";
import { useWorkspaceGitState } from "@/features/git/hooks/useWorkspaceGitState.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { ConversationStatusPanel } from "@/features/conversation/timeline/ConversationStatusPanel.js";
import { SubagentDirectorySidePane } from "@/features/app-shell/side-pane/SubagentDirectorySidePane.js";
import { SubagentSessionSidePane } from "@/features/app-shell/side-pane/SubagentSessionSidePane.js";
import type { SubagentDirectorySidePaneTab } from "@/features/app-shell/model/workspaceSidePane.js";
import { fixture, origin, services, metrics } from "./git-session-refresh-runtime.js";
import { RemoteExecutionFixture } from "./git-session-refresh-remote.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const params = new URLSearchParams(location.search);
const broadcastService = {
  send: async () => {},
  onMessage: () => () => {},
} as unknown as IBroadcastService;
let directoryMounts = 0;
function Directory({ onOpen }: { onOpen: (child: string) => void }) {
  useEffect(() => {
    directoryMounts++;
  }, []);
  const tab: SubagentDirectorySidePaneTab = {
    id: "directory",
    type: "subagent-directory",
    title: "Agents",
    workspaceKey: origin,
    workspacePath: origin,
    rootSessionId: "parent",
    parentSessionId: "parent",
  };
  return (
    <SubagentDirectorySidePane
      tab={tab}
      onOpenSubagentSession={(request) => {
        fixture.openedChild = request.childSessionId;
        onOpen(request.childSessionId);
      }}
    />
  );
}
const FIXTURE_ROLE_AGENTS: AgentSummary[] = [
  {
    id: "built-in:built-in:reviewer",
    name: "reviewer",
    description: "代码审查专家",
    systemPrompt: "只读审查",
    color: "orange",
    disallowedTools: ["Edit", "Write", "NotebookEdit"],
    path: "built-in:reviewer",
    scope: "built-in",
    source: "built-in",
    enabled: true,
    readOnly: true,
  },
  {
    id: "built-in:built-in:tester",
    name: "tester",
    description: "测试工程师",
    systemPrompt: "回归验证",
    color: "red",
    path: "built-in:tester",
    scope: "built-in",
    source: "built-in",
    enabled: true,
    readOnly: true,
  },
];

function Fixture() {
  const [refreshToken, setRefreshToken] = useState(0);
  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);
  const [task, setTask] = useState("parent");
  const [agentOpen, setAgentOpen] = useState(false);
  const [directory, setDirectory] = useState(false);
  const [child, setChild] = useState<string | null>(null);
  const [historyOnly, setHistoryOnly] = useState(false);
  const [panelVariant, setPanelVariant] = useState<"mini" | "panel" | null>("panel");
  const { execution, gitState } = useWorkspaceGitState({
    workspacePath: origin,
    sessionId: task,
    gitRefreshToken: refreshToken,
    includeExtendedData: false,
    livePanelVisible: false,
    autoRefreshEnabled: true,
    onAutoRefresh: refresh,
  });
  Object.assign(fixture, {
    metrics: () => ({
      ...metrics,
      directoryMounts,
      executionPath: execution.workspace?.workspacePath,
      agentOpen,
      branch: gitState.summary.branchName,
    }),
    refresh,
    commit: () => {
      fixture.dirty = false;
      refresh();
    },
    historyOnly: () => setHistoryOnly(true),
    collapse: () => setPanelVariant("mini"),
    switchTask: setTask,
    invalidate: () => useWorktreeLifecycleStore.getState().invalidate(origin),
  });
  return (
    <div className="p-3 text-foreground">
      <output data-testid="execution">{execution.workspace?.workspacePath ?? "pending"}</output>
      <section className="relative" style={{ minHeight: 640 }} data-testid="status">
        <ConversationStatusPanel
          workspacePath={execution.workspace?.workspacePath ?? origin}
          parentSessionId={task}
          rootSessionId={task}
          gitSummary={historyOnly ? undefined : gitState.summary}
          onRefreshGit={historyOnly ? undefined : refresh}
          showRolesSection={!historyOnly}
          roleAgents={historyOnly ? undefined : FIXTURE_ROLE_AGENTS}
          autoRoleDelegation
          endedSubagentCount={4}
          summaryPanelVariantOverride={panelVariant}
          onVariantChange={setPanelVariant}
          agentSectionOpen={agentOpen}
          onAgentSectionOpenChange={setAgentOpen}
          onOpenSubagentDirectory={() => setDirectory(true)}
        />
      </section>
      {execution.workspace && directory ? (
        <section data-testid="directory">
          <Directory onOpen={setChild} />
        </section>
      ) : null}
      {execution.workspace && child ? (
        <section className="h-96" data-testid="child-transcript">
          <SubagentSessionSidePane
            tab={{
              id: `child-${child}`,
              type: "subagent-session",
              title: child,
              workspaceKey: origin,
              workspacePath: origin,
              rootSessionId: "parent",
              parentSessionId: "parent",
              childSessionId: child,
              subagentType: "review",
            }}
            focused
            onOpenSubagentSession={(request) => setChild(request.childSessionId)}
          />
        </section>
      ) : null}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ServiceProvider services={services}>
      <PlatformProvider platform={platform}>
        <StoreProvider broadcastService={broadcastService}>
          <TabStoreProvider>
            <LCodeIntlProvider initialLocale={params.has("english") ? "en-US" : "zh-CN"}>
              <TooltipProvider>
                {params.has("identity") ? <RemoteExecutionFixture /> : <Fixture />}
              </TooltipProvider>
            </LCodeIntlProvider>
          </TabStoreProvider>
        </StoreProvider>
      </PlatformProvider>
    </ServiceProvider>
  </StrictMode>,
);
