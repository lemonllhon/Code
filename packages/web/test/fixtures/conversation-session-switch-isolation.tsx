import "@lcode/ui/styles.css";
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import {
  conversationSnapshotSchema,
  type CommandEnvelope,
  type ConversationRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type TopicFrameDeliveryKind,
} from "@lcode/shared/lcode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { DesktopPetProvider } from "@/features/pet-market/DesktopPetProvider.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { SessionDataLayer } from "@/features/conversation/transport/sessionDataLayer.js";
import { SessionPane } from "@/features/conversation/timeline/SessionPane.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "@/features/conversation/timeline/V4ConversationContext.js";
import {
  conversation as baseConversation,
  conversationContext,
  modelView,
  noop,
  platform,
  selection,
  services as baseServices,
  workspacePath,
} from "./mobile-layout-data.js";

function buildLongSessionRows(prefix: string, sharedTurnIds: readonly string[]): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let rowId = 1;
  for (let index = 0; index < sharedTurnIds.length; index += 1) {
    const turnId = sharedTurnIds[index]!;
    const base = { turnId, productTurnId: turnId, createdAt: 1_760_000_000_000 + rowId * 1_000 };
    rows.push({
      ...base,
      rowId,
      entityId: `${prefix}-user-${rowId}`,
      createdAtSeq: rowId,
      kind: "userInput",
      origin: "realUser",
      text: `${prefix} question ${index + 1}`,
    });
    rowId += 1;
    rows.push({
      ...base,
      rowId,
      entityId: `${prefix}-assistant-${rowId}`,
      createdAtSeq: rowId,
      kind: "assistantText",
      state: "complete",
      text:
        `${prefix} reply ${index + 1}\n\n` +
        Array.from(
          { length: 8 },
          (_, line) => `- ${prefix} detail ${index + 1}.${line + 1}: verified timeline isolation.`,
        ).join("\n"),
    });
    rowId += 1;
  }
  return rows;
}

function buildSnapshot(
  sessionId: string,
  rows: ConversationRow[],
  options: { seq?: number; logEpoch?: string; includeImportedShare?: boolean } = {},
): ConversationSnapshot {
  const seq = options.seq ?? rows.length;
  const { sharedContextImport: _ignored, ...baseWithoutShare } = baseConversation;
  return conversationSnapshotSchema.parse({
    ...baseWithoutShare,
    sessionId,
    logEpoch: options.logEpoch ?? `epoch-${sessionId}`,
    seq,
    revision: seq,
    ...(options.includeImportedShare
      ? {
          sharedContextImport: {
            contextId: "ctx-alpha",
            title: "Imported Alpha Share",
            shareUrl: "https://example.invalid/cn/share/alpha",
            status: "attached" as const,
          },
        }
      : {}),
    meta: { title: `Session ${sessionId}`, titleSource: "default" },
    rows: {
      window: rows,
      firstRowId: rows[0]?.rowId ?? null,
      lastRowId: rows.at(-1)?.rowId ?? null,
      totalCount: rows.length,
    },
  });
}

function createSwitchHarness() {
  const alphaRows = buildLongSessionRows("ALPHA", [
    "turn-shared-1",
    "turn-shared-2",
    "turn-alpha-3",
  ]);
  const betaRows = buildLongSessionRows("BETA", ["turn-shared-1", "turn-shared-2"]);
  const snapshots = new Map<string, ConversationSnapshot>([
    ["sess-alpha", buildSnapshot("sess-alpha", alphaRows, { includeImportedShare: true })],
    ["sess-beta", buildSnapshot("sess-beta", betaRows)],
  ]);
  const commands: CommandEnvelope[] = [];
  if (new URLSearchParams(location.search).has("workflowQuestion")) {
    const snapshot = snapshots.get("sess-beta")!;
    snapshots.set(
      "sess-beta",
      conversationSnapshotSchema.parse({
        ...snapshot,
        workflowRuns: {
          revision: 1,
          runs: [
            {
              runId: "run-beta",
              status: "running",
              usage: { spentTokens: 0, nodesUsed: 0 },
              actors: [],
              nodes: [],
              lastEventSequence: 1,
              pendingQuestions: [
                { qid: "q-beta", question: "Pick the target", options: ["A", "B"] },
              ],
            },
          ],
        },
      }),
    );
  }

  let frameListener:
    | ((frame: ConversationTopicFrame, ctx?: { deliveryKind: TopicFrameDeliveryKind }) => void)
    | null = null;
  let subCounter = 0;
  const activeSubscriptions = new Map<string, { subscriptionId: string; logEpoch: string }>();

  const transport: ConversationTransport = {
    onFrame: (listener) => {
      frameListener = listener;
      return () => {
        if (frameListener === listener) frameListener = null;
      };
    },
    onAssemblyFault: () => noop,
    onRuntimeRestart: () => noop,
    subscribe: async ({ topic }) => {
      const sessionId = topic.slice("conversation/".length);
      const current = snapshots.get(sessionId) ?? buildSnapshot(sessionId, []);
      const subscriptionId = `sub-${++subCounter}`;
      activeSubscriptions.set(sessionId, { subscriptionId, logEpoch: current.logEpoch });
      setTimeout(() => {
        frameListener?.(
          {
            topic,
            subscriptionId,
            fromSeq: 0,
            toSeq: current.seq,
            sentAt: Date.now(),
            payload: { kind: "snapshot", snapshot: current },
          },
          { deliveryKind: "initial" },
        );
      }, 0);
      return { ack: { subscriptionId, logEpoch: current.logEpoch, mode: "snapshot" } };
    },
    activate: noop,
    resync: async ({ subscriptionId }) => ({
      ack: { subscriptionId, mode: "snapshot" },
    }),
    unsubscribe: async () => {},
    sendCommand: async (envelope) => {
      commands.push(envelope);
      return {
        commandId: envelope.commandId,
        status: "rejected",
        reasonCode: "fixture_disabled",
        revisionAtDecision: 1,
      };
    },
    queryCommands: async () => ({ commands: [] }),
    rowsRange: async () => ({ rows: [], atLogEpoch: "epoch", hasMore: false }),
    plans: async () => ({ plans: [], atSeq: 1, atLogEpoch: "epoch" }),
    workflowRunEvents: async () => ({ events: [] }),
    workflowRuns: async () => ({ runs: [] }),
    workflowRunArtifacts: async () => ({ artifacts: [] }),
    workflowRunArtifactData: async () => ({ entries: [], nextCursor: null }),
    workflowRunArtifactRead: async () => ({ data: "", totalBytes: 0, eof: true }),
    workflowRunWorkspace: async () => ({ nodes: [] }),
    workflowRunNodeResult: async () => ({ found: false }),
    fileChanges: async () => ({ files: [], totalAdded: 0, totalRemoved: 0 }),
    fileRewindPreview: async () => ({ available: false, files: [] }),
    attachmentPut: async ({ fileName }) => ({ ref: `fixture:${fileName}` }),
    attachmentRead: async () => ({ data: new Uint8Array(), mimeType: "text/plain" }),
    attachmentReadRange: async () => ({
      data: new Uint8Array(),
      totalBytes: 0,
      mimeType: "text/plain",
    }),
  };

  const layer = new SessionDataLayer({ transport });
  const contextValue: V4ConversationContextValue = {
    ...conversationContext,
    layer,
    sendCommand: transport.sendCommand,
    fileChanges: transport.fileChanges,
    fileRewindPreview: transport.fileRewindPreview,
    workflowRunEvents: transport.workflowRunEvents,
    workflowRuns: transport.workflowRuns,
    workflowRunArtifacts: transport.workflowRunArtifacts,
    workflowRunArtifactData: transport.workflowRunArtifactData,
    workflowRunArtifactRead: transport.workflowRunArtifactRead,
    workflowRunWorkspace: transport.workflowRunWorkspace,
    workflowRunNodeResult: transport.workflowRunNodeResult,
    attachmentPut: transport.attachmentPut,
    attachmentRead: transport.attachmentRead,
    attachmentReadRange: transport.attachmentReadRange,
    onRuntimeRestart: transport.onRuntimeRestart,
  };
  const services: IServiceAccessor = {
    ...baseServices,
    subagentsService: {
      list: async () => ({
        agents: [],
        userAgents: [],
        pluginAgents: [],
        capability: { userScopeAvailable: false },
      }),
    },
    lcodeTaskService: {
      ...baseServices.lcodeTaskService,
      getTaskMeta: async ({ taskId }: { taskId: string }) => ({ taskId }),
    },
    promptAttachmentTransferService: {
      ...baseServices.promptAttachmentTransferService,
      cleanup: async () => {},
      cancel: async () => {},
      adopt: async () => {},
    },
    gitService: {
      ...baseServices.gitService,
      getRepositorySummary: async ({ workspacePath: target }: { workspacePath: string }) => ({
        workspacePath: target,
        repoRoot: target,
        workspaceInRepoPath: "",
        autoRefreshWatchPaths: [],
        branchName: "main",
        headRefType: "branch" as const,
        trackingBranchName: null,
        ahead: 0,
        behind: 0,
        isDirty: false,
        isGitAvailable: true,
        isRepository: true,
      }),
    },
    modelSelectionService: {
      getView: async () => ({ ...modelView, effectiveSelection: selection }),
      onDidChange: () => ({ dispose: noop }),
    },
    worktreeService: {
      getCapabilities: async ({ workspacePath: target }: { workspacePath: string }) => ({
        supported: false,
        create: false,
        repositoryRoot: target,
        currentBranch: "main",
      }),
      getBinding: async () => null,
      list: async () => [],
    },
    projectExecutionSetService: {
      list: async () => [],
      onDidChange: () => ({ dispose: noop }),
    },
    conversationShareService: {
      getImportedConversation: async ({ contextId }: { contextId: string }) => {
        if (contextId !== "ctx-alpha") return null;
        return {
          shareId: "share-alpha",
          contextId: "ctx-alpha",
          title: "Imported Alpha Share",
          unsupportedRowCount: 0,
          artifacts: [],
          rows: [
            {
              rowId: 901,
              entityId: "imported-user-901",
              turnId: "imported-turn-1",
              productTurnId: "imported-turn-1",
              kind: "userInput",
              origin: "realUser",
              createdAt: 1_759_999_000_000,
              createdAtSeq: 1,
              text: "IMPORTED_ALPHA_SHARE_USER_PROMPT",
            },
            {
              rowId: 902,
              entityId: "imported-assistant-902",
              turnId: "imported-turn-1",
              productTurnId: "imported-turn-1",
              kind: "assistantText",
              state: "complete",
              createdAt: 1_759_999_001_000,
              createdAtSeq: 2,
              text: "IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY",
            },
          ],
        };
      },
    },
  } as unknown as IServiceAccessor;

  const emitContinuousDelta = (sessionId: string, text: string) => {
    const current = snapshots.get(sessionId);
    const sub = activeSubscriptions.get(sessionId);
    if (!current || !sub) throw new Error(`No active subscription for ${sessionId}`);
    const nextRowId = (current.rows.lastRowId ?? 0) + 1;
    const nextRow: ConversationRow = {
      rowId: nextRowId,
      entityId: `live-assistant-${nextRowId}`,
      turnId: `turn-live-${nextRowId}`,
      productTurnId: `turn-live-${nextRowId}`,
      createdAt: Date.now(),
      createdAtSeq: nextRowId,
      kind: "assistantText",
      state: "complete",
      text,
    };
    const nextSeq = current.seq + 1;
    const updated = buildSnapshot(sessionId, [...current.rows.window, nextRow], {
      seq: nextSeq,
      logEpoch: current.logEpoch,
    });
    snapshots.set(sessionId, updated);
    frameListener?.(
      {
        topic: `conversation/${sessionId}`,
        subscriptionId: sub.subscriptionId,
        fromSeq: current.seq,
        toSeq: nextSeq,
        sentAt: Date.now(),
        payload: {
          kind: "deltas",
          deltas: [{ op: "row.appended", row: nextRow }],
        },
      },
      { deliveryKind: "online" },
    );
  };

  const emitReplayableSnapshot = (
    sessionId: string,
    text: string,
    questionState?: "otherInput" | "ownerLost" | "ready",
  ) => {
    const current = snapshots.get(sessionId);
    const sub = activeSubscriptions.get(sessionId);
    if (!current || !sub) throw new Error(`No active subscription for ${sessionId}`);
    const nextRowId = (current.rows.lastRowId ?? 0) + 1;
    const nextRow: ConversationRow = {
      rowId: nextRowId,
      entityId: `replay-assistant-${nextRowId}`,
      turnId: `turn-replay-${nextRowId}`,
      productTurnId: `turn-replay-${nextRowId}`,
      createdAt: Date.now(),
      createdAtSeq: nextRowId,
      kind: "assistantText",
      state: "complete",
      text,
    };
    const nextSeq = current.seq + 5;
    const updated = buildSnapshot(sessionId, [...current.rows.window, nextRow], {
      seq: nextSeq,
      logEpoch: current.logEpoch,
    });
    if (questionState) updated.workflowRuns = current.workflowRuns;
    if (questionState === "ownerLost") updated.workflowOwnerUnavailable = "owner_changed";
    if (questionState === "otherInput") {
      updated.pendingInteractions = [
        {
          interactionId: "blocking-input",
          kind: "userInput",
          anchorRowId: null,
          createdAt: Date.now(),
          payload: { kind: "userInput", prompt: "Main agent prompt", freeText: true },
        },
      ];
    }
    snapshots.set(sessionId, updated);
    frameListener?.(
      {
        topic: `conversation/${sessionId}`,
        subscriptionId: sub.subscriptionId,
        fromSeq: 0,
        toSeq: nextSeq,
        sentAt: Date.now(),
        payload: { kind: "snapshot", snapshot: updated },
      },
      { deliveryKind: "recovery" },
    );
  };

  return { contextValue, services, emitContinuousDelta, emitReplayableSnapshot, commands };
}

function SessionSwitchIsolationFixture() {
  const [sessionId, setSessionId] = useState<string | null>("sess-alpha");
  const harness = useMemo(() => createSwitchHarness(), []);

  Object.assign(globalThis, {
    __switchIsolationFixture: {
      commands: harness.commands,
      selectSession: (next: string | null) => setSessionId(next),
      startDraft: () => setSessionId(null),
      emitContinuousDelta: harness.emitContinuousDelta,
      emitReplayableSnapshot: harness.emitReplayableSnapshot,
    },
  });

  return (
    <ServiceProvider services={harness.services}>
      <PlatformProvider platform={platform}>
        <StoreProvider broadcastService={harness.services.broadcastService}>
          <TabStoreProvider>
            <LCodeIntlProvider initialLocale="zh-CN">
              <TooltipProvider>
                <DesktopPetProvider>
                  <V4ConversationContext value={harness.contextValue}>
                    <main className="flex h-dvh flex-col">
                      <SessionPane
                        paneId="isolation-fixture"
                        sessionId={sessionId}
                        workspacePath={workspacePath}
                      />
                    </main>
                  </V4ConversationContext>
                </DesktopPetProvider>
              </TooltipProvider>
            </LCodeIntlProvider>
          </TabStoreProvider>
        </StoreProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}

createRoot(document.getElementById("root")!).render(<SessionSwitchIsolationFixture />);
