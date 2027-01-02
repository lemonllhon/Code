/* eslint-disable max-lines -- 发送夹具同时覆盖 composer、工作树准备与时间线故障注入，保持一个可复用浏览器入口。 */
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { useConversationShareSelectionStore } from "@/features/conversation/share/conversationShareSelectionStore.js";
import { useWorktreeSettingsNavigation } from "@/features/worktree/store/worktreeSidebarStore.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ModelSelectionView, WorktreeBinding } from "@lcode/services";
import type {
  CommandEnvelope,
  ConversationDelta,
  ConversationSnapshot,
  ConversationRow,
} from "@lcode/shared/lcode-protocol-v4";
import type { SessionPhase } from "@lcode/shared/lcode-protocol-v4";
import { currentSessionPetSummary } from "@/features/pet-market/currentSessionPetSummary.js";
import type { ConversationStoreStatus } from "@/features/conversation/timeline/conversationProjectionStore.js";
import { useGitFailureComposerBridge } from "@/features/git/hooks/useGitFailureHandoff.js";
import { GitFailureAction } from "@/features/git/action-menu/GitFailureAction.js";
import { ConversationComposer } from "@/features/conversation/timeline/ConversationComposer.js";
import { ConversationTimeline } from "@/features/conversation/timeline/ConversationTimeline.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { createCommandEnvelope } from "@/features/conversation/transport/commandFactory.js";
import {
  DraftWorktreeConversation,
  hasDraftWorktreePreparation,
  SessionWorktreePreparation,
} from "@/features/worktree/WorktreeConversationPreparation.js";
import { createComposerSubmissionConfig } from "@/features/composer/core/composerSubmissionConfig.js";
import { updateDraftModelSelectionOption } from "@/features/composer/core/draftModelSelection.js";
import {
  persistV4ComposerDraft,
  type V4ComposerDraft,
} from "@/features/composer/core/composerDraftStore.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TabStoreProvider, useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "@/features/conversation/timeline/V4ConversationContext.js";
import { SessionDataLayer } from "@/features/conversation/transport/sessionDataLayer.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";
import type { ConversationDropTargetController } from "@/features/composer/core/conversationDropTarget.js";
import { platform } from "./git-backup-platform.js";
import { WorktreeManagementActions } from "@/features/worktree/WorktreeManagementActions.js";
import { createReviewWorkspaceFixture } from "./review-workspace-service.js";
import { installRemoteDirectoryAttachmentBridge } from "./remote-directory-attachment-bridge.js";
import "@lcode/ui/styles.css";
import { PipelineRowsFixture } from "./pipeline-rows.js";
import { PermissionModeFixture } from "./permission-mode-switch.js";
import { RoutingRetrySessionsFixture } from "./routing-retry-sessions.js";
import { applyTheme, isThemeValue } from "@/styles/useTheme.js";
import { QuickConversationSurface } from "@/features/command-center/quick-conversation/QuickConversationSurface.js";
import { DesktopPetProvider } from "@/features/pet-market/DesktopPetProvider.js";
import {
  installInlineQuickConversationPlatform,
  installQuickConversationFixture,
} from "./quick-conversation-fixture.js";
import { installNativeQuickConversationPlatform } from "./quick-conversation-native-platform.js";
import { PetSettingsSection } from "@/features/settings/general/PetSettingsSection.js";
import { RemoteBrowserNavigationScopeContext } from "@/features/browser-use/hooks/useRemoteBrowserNavigationPersistence.js";
import { petDisplayModeSchema, type AppSettings } from "@lcode/shared";
import { shouldIgnoreEscapeForStopGeneration } from "@/features/composer/core/escapeStop.js";
import { useSessionReferenceDragFixture } from "./session-reference-drag.js";
import { sidebarExecutionSetFixture } from "./sidebar-execution-set-service.js";
import { DraftWorkspaceExecutionControls } from "@/features/worktree/DraftWorkspaceExecutionControls.js";
import { ChatEmptyWorkspacePreviewMenu } from "@/features/conversation/components/ChatEmptyState.js";

const query = new URLSearchParams(location.search);
const projectless = query.has("projectless");
const worktreeRecovery = query.has("worktree-recovery");
const ownerRecovery = query.has("owner-recovery") || worktreeRecovery;
const FixtureSessionPane =
  projectless || ownerRecovery
    ? (await import("@/features/conversation/timeline/SessionPane.js")).SessionPane
    : null;
const ShareTimeline = query.has("shareUserMessages")
  ? (await import("@lcode/ui/conversation-share-readonly")).ConversationShareReadonlyTimeline
  : null;
const previewTheme = query.get("theme");
if (isThemeValue(previewTheme)) applyTheme(previewTheme);
const previewWidth = Number(query.get("previewWidth"));
const remoteProviders = query.has("remoteProviders");
const imageGeneration = query.has("imageGeneration");
const modelEmphasis = query.has("modelEmphasis");
const remoteAttachments = query.has("remoteAttachments");
const existing = query.has("existing");
const worktree = query.has("worktree");
const initialSessionId = existing ? (query.get("session") ?? "existing-session") : null;
const workspacePath = remoteProviders ? "/fixture/ssh" : "/fixture/origin";
const oauthCompatibility = query.has("oauthCompatibility");
const catalogSpeeds = query.get("catalogSpeeds")?.split(",");
const speedOptions =
  catalogSpeeds ??
  (query.has("noSpeed")
    ? []
    : oauthCompatibility
      ? ["default", "fast"]
      : query.has("oauthTiers")
        ? ["default", "priority"]
        : query.has("standardOnly")
          ? ["standard"]
          : ["standard", "fast"]);
const modelSelection = {
  providerId: remoteProviders ? "openai" : "custom",
  modelId: "demo",
  options: {
    reasoningLevel: query.get("initialThought") ?? "high",
    ...(query.has("initialSpeed")
      ? { speed: query.get("initialSpeed")! }
      : speedOptions.length
        ? { speed: oauthCompatibility ? speedOptions[0]! : speedOptions.at(-1)! }
        : {}),
  },
};
const baseView = {
  revision: 1,
  providers: [
    {
      providerId: "custom",
      providerName: "Fixture",
      config: imageGeneration
        ? { api: { type: "openai-chat-completions" }, access: { type: "api-key" } }
        : { api: { type: "anthropic" } },
      models: [
        "demo",
        ...(imageGeneration ? ["gpt-image-2"] : []),
        ...(modelEmphasis ? ["gpt-6.1-sol", "gpt-6-luna"] : []),
      ].map((modelId) => ({
        modelId,
        config: {
          optionSpecs: {
            reasoningLevel: {
              values: query.has("thoughtLevels")
                ? (query
                    .get("thoughtLevels")
                    ?.split(",")
                    .filter((value) => value.length > 0) ?? [])
                : ["low", "high"],
              map: "{}",
            },
            maxOutputTokens: { max: 4096, map: "{}" },
            ...(speedOptions.length
              ? {
                  speed: {
                    values: speedOptions,
                    ...(oauthCompatibility || catalogSpeeds ? { defaultValue: "default" } : {}),
                    map: "{}",
                  },
                }
              : {}),
          },
        },
      })),
    },
  ],
} as unknown as ModelSelectionView;
const view = remoteProviders
  ? {
      ...baseView,
      providers: [
        ["openai", "OpenAI"],
        ["oauth:copilot", "GitHub Copilot"],
        ["oauth:workbuddy-ai", "WorkBuddy AI"],
        ["oauth:codex", "OpenAI Codex"],
        ["oauth:antigravity-cli", "Antigravity CLI"],
        ["oauth:workbuddy", "WorkBuddy"],
      ].map(([providerId, providerName]) => ({
        ...baseView.providers[0]!,
        providerId: providerId!,
        providerName,
      })),
    }
  : baseView;
const services = {
  settingService: { get: async () => ({}), update: async () => {} },
  clientConfigService: { getSnapshot: async () => ({ pluginStoreOrder: null }) },
  lcodeAgentService: {},
  // 输入预览也会读取 @ 子代理目录；空目录需显式返回，避免用缺失服务制造控制台错误。
  subagentsService: {
    list: async () => ({
      agents: [],
      userAgents: [],
      pluginAgents: [],
      capability: { userScopeAvailable: false },
    }),
  },
  lcodeTaskService: { getTaskMeta: async ({ taskId }: { taskId: string }) => ({ taskId }) },
  // SessionPane 会订阅项目角色变化，空对象会在首发前使整个夹具卸载。
  broadcastService: { onMessage: () => ({ dispose: () => undefined }) },
  promptAttachmentTransferService: {
    cleanup: async () => {},
    cancel: async () => {},
    adopt: async () => {},
  },
  gitService: createReviewWorkspaceFixture(),
} as unknown as IServiceAccessor;
const attachmentPlatform = remoteAttachments
  ? installRemoteDirectoryAttachmentBridge(services, platform)
  : platform;
const composerPlatform = query.has("nativeQuick")
  ? installNativeQuickConversationPlatform(attachmentPlatform)
  : query.has("quick")
    ? installInlineQuickConversationPlatform(attachmentPlatform)
    : attachmentPlatform;
if (query.has("reading-preview")) {
  const results: unknown[] = [];
  Reflect.set(globalThis, "__readingOpenResults", results);
  Object.assign(composerPlatform, {
    reportArmsCustomEvent: async (payload: { name: string; properties: unknown }) => {
      if (payload.name === "perf_ui_session_open_result") results.push(payload.properties);
    },
  });
}
if (query.has("quick"))
  installQuickConversationFixture(services, {
    workspacePath,
    workspaceIdentity: remoteAttachments ? "remote-fixture-folder" : undefined,
    remoteSessionId: remoteAttachments ? "remote-folder-session" : undefined,
  });
const context = {
  layer: new SessionDataLayer({
    transport: {
      subscribe: async () => ({
        ack: { subscriptionId: "noop", logEpoch: "fixture", mode: "snapshot" },
      }),
      activate: () => {},
      unsubscribe: async () => {},
      onFrame: () => () => {},
      onAssemblyFault: () => () => {},
      onRuntimeRestart: () => () => {},
      queryCommands: async ({
        commands,
      }: {
        commands: { sessionId: string | null; commandId: string }[];
      }) => ({
        results: commands.map((key) => ({
          key,
          result: { commandId: key.commandId, status: "accepted", revisionAtDecision: 1 },
        })),
      }),
      plans: async () => ({ plans: [], atSeq: 0, atLogEpoch: "fixture" }),
    } as unknown as ConversationTransport,
  }),
} as unknown as V4ConversationContextValue;

function ProjectlessSendFixture() {
  const addTab = useTabStore((state) => state.addTab);
  const [scope, setScope] = useState<{ path: string; identity?: string } | null>(null);
  const [commands] = useState<CommandEnvelope[]>([]);
  const [capabilityReads] = useState<string[]>([]);
  const [paneSummaryReads] = useState<string[]>([]);
  const project = "/fixture/project";
  const backing = "/fixture/conversation";
  const priority = query.has("execution-priority");
  const fixed = query.has("execution-fixed");
  const [gitState, setGitState] = useState<"repo" | "folder" | "missing" | "pending" | "error">(
    "repo",
  );
  const gitSummary =
    gitState === "error"
      ? null
      : !scope || gitState === "pending"
        ? undefined
        : {
            workspacePath: scope.path,
            repoRoot: scope.path,
            workspaceInRepoPath: "",
            branchName: gitState === "repo" ? "main" : null,
            trackingBranchName: null,
            headRefType: "branch" as const,
            ahead: 0,
            behind: 0,
            isDirty: false,
            isGitAvailable: gitState !== "missing",
            isRepository: gitState === "repo",
            autoRefreshWatchPaths: [],
          };
  const [tree] = useState(() => sidebarExecutionSetFixture(project, undefined, []));
  const [locations] = useState(() => ({
    allowTree: true,
    holdRead: priority && !fixed,
    release: () => {},
  }));
  const fixtureServices = useMemo(
    () =>
      ({
        ...services,
        ...(query.has("split-draft")
          ? {
              gitService: {
                ...services.gitService,
                getRepositorySummary: async ({ workspacePath }: { workspacePath: string }) => {
                  paneSummaryReads.push(workspacePath);
                  if (query.has("split-read-error"))
                    throw new Error("fixture repository read failed");
                  return {
                    workspacePath,
                    isGitAvailable: true,
                    isRepository: true,
                    branchName: "main",
                  };
                },
              },
            }
          : {}),
        settingService: {
          ...services.settingService,
          get: async () => ({
            defaultSessionExecutionMode: "worktree",
            ...(query.has("managed-workset")
              ? {
                  projectExecutionPreferences: { [project]: { environmentPolicy: "managed" } },
                }
              : {}),
            ...(priority
              ? {
                  defaultSessionExecutionPriority: ["executionSet", "worktree", "local"],
                  ...(fixed
                    ? {
                        projectExecutionPreferences: {
                          [project]: {
                            executionPreference: { kind: "fixed", mode: "executionSet" },
                          },
                        },
                      }
                    : {}),
                }
              : {}),
            localProjects: [
              {
                id: "project",
                name: "Project fixture",
                primaryFolderPath: project,
                sourceFolderPaths: [project, "/fixture/other-repo"],
              },
            ],
          }),
        },
        modelSelectionService: {
          getView: async () => ({ ...view, effectiveSelection: modelSelection }),
          onDidChange: () => ({ dispose() {} }),
        },
        worktreeService: {
          getCapabilities: async ({ workspacePath }: { workspacePath: string }) => {
            capabilityReads.push(workspacePath);
            return {
              supported: locations.allowTree,
              create: locations.allowTree,
              repositoryRoot: workspacePath,
              currentBranch: "main",
            };
          },
          getBinding: async () => null,
          list: async () => [],
        },
        projectExecutionSetService: {
          ...tree.service,
          async list(request: { workspacePath: string; workspaceIdentity?: string }) {
            if (request.workspacePath !== project || request.workspaceIdentity || fixed) return [];
            if (locations.holdRead)
              await new Promise<void>((resolve) => {
                locations.release = resolve;
              });
            return tree.service.list(request);
          },
        },
      }) as unknown as IServiceAccessor,
    [capabilityReads, fixed, locations, paneSummaryReads, priority, tree],
  );
  const fixtureContext = useMemo(
    () =>
      ({
        ...context,
        onRuntimeRestart: () => () => {},
        sendCommand: async (envelope: CommandEnvelope) => {
          commands.push(envelope);
          if (query.has("strict-first")) {
            if (envelope.type === "sendStrictGoalCommand") {
              if (query.has("lost-ack")) throw new Error("fixture lost receipt");
              const first = commands.filter((item) => item.type === envelope.type).length === 1;
              return {
                commandId: envelope.commandId,
                status: first ? "failed" : "accepted",
                revisionAtDecision: 1,
              };
            }
            if (envelope.type === "createSession")
              return {
                commandId: envelope.commandId,
                status: "accepted",
                result: { type: "createSession", sessionId: "strict-new" },
              };
          }
          const payload = envelope.payload as {
            firstInput?: unknown;
            workspaceId?: string;
            execution?: { mode?: string };
          };
          // 拒绝后台预热以单独验证实际发送，并给对话目录错误工作树请求返回真实的拒绝类型。
          if (
            !payload.firstInput ||
            (payload.workspaceId === backing && payload.execution?.mode === "worktree")
          ) {
            return {
              commandId: envelope.commandId,
              status: "failed",
              reasonCode: "fault.command.worktreePreparationFailed",
            };
          }
          return {
            commandId: envelope.commandId,
            status: "accepted",
            result: { type: "createSession", sessionId: "session-fixture" },
          };
        },
      }) as V4ConversationContextValue,
    [commands],
  );
  Object.assign(globalThis, {
    __projectlessSend: {
      commands,
      capabilityReads,
      paneSummaryReads,
      setGitState,
      removeWorksetMember: tree.removeMember,
      failWorkset: tree.fail,
      resolveLocations: () => {
        locations.holdRead = false;
        locations.release();
      },
      archiveWorkset: () =>
        tree.service.archive({
          workspacePath: project,
          executionSetId: tree.snapshot().id,
          expectedRevision: tree.snapshot().revision,
        }),
      blockTree: () => {
        locations.allowTree = false;
      },
      seedOldFailure: () => {
        const envelope = createCommandEnvelope({
          type: "createSession",
          sessionId: null,
          payload: { workspaceId: backing, execution: { mode: "worktree" } },
        });
        const store = useDraftExecutionStore.getState();
        store.begin(backing, envelope.commandId, false, { mode: "worktree" }, envelope);
        store.settle(backing, envelope.commandId, "fault.command.worktreePreparationFailed");
      },
    },
  });

  const select = (path: string, purpose: "project" | "conversation", identity?: string) => {
    addTab(path, { workspacePurpose: purpose, workspaceIdentity: identity });
    setScope({ path, identity });
  };
  return (
    <div className="flex h-dvh flex-col">
      <div>
        <button onClick={() => select(project, "project")}>Project draft</button>
        <button onClick={() => select(backing, "conversation")}>Projectless draft</button>
        <button onClick={() => select(backing, "project", "remote-fixture")}>
          Same-path remote draft
        </button>
      </div>
      <ServiceProvider services={fixtureServices}>
        <V4ConversationContext value={fixtureContext}>
          {scope && FixtureSessionPane ? (
            <FixtureSessionPane
              key={scope.identity ?? scope.path}
              paneId="projectless-fixture"
              sessionId={null}
              workspacePath={scope.path}
              workspaceIdentity={scope.identity}
              readOwnDraftGitSummary={query.has("split-draft")}
              gitSummary={query.has("split-draft") ? undefined : gitSummary}
              draftComposerHeader={
                (priority || query.has("git-locations")) && scope.path === project ? (
                  <>
                    <ChatEmptyWorkspacePreviewMenu
                      workspacePath={project}
                      workspaceTabs={[]}
                      onSelectWorkspace={() => {}}
                      onSelectConversationWorkspace={() => select(backing, "conversation")}
                      onConnectRemote={async () => "unused"}
                      onSelectRemoteProject={async () => {}}
                      onCancelRemoteProject={async () => {}}
                    />
                    <DraftWorkspaceExecutionControls
                      workspacePath={project}
                      dirtyFileCount={0}
                      onRefreshGit={() => setGitState("repo")}
                      gitSummary={gitSummary}
                    />
                  </>
                ) : undefined
              }
            />
          ) : null}
        </V4ConversationContext>
      </ServiceProvider>
    </div>
  );
}

const fixture = {
  settingsTarget: () => useWorktreeSettingsNavigation.getState().target,
  uploads: [] as { draftId?: string; sessionId?: string }[],
  calls: [] as { text: string; options: unknown }[],
  stops: 0,
  selectSession: (_sessionId: string | null) => {},
  selectQuickWorkspace: (_path: string) => {},
  holdPetImage: false,
  petImageRequests: 0,
  releasePetImage: () => {},
  holdPetTarget: false,
  petTargetId: "",
  releasePetTarget: () => {},
  reply: (_text: string) => {},
  activity: (_phase: SessionPhase, _pending = false) => {},
  projectionStatus: (_status: ConversationStoreStatus) => {},
  petDetails: (_details: Partial<Pick<ConversationSnapshot, "meta" | "rows" | "plan">>) => {},
  fail: false,
  hold: false,
  release: () => {},
  prepare: false,
  preparation: null as WorktreeBinding | null,
  updates: [] as unknown[],
  hideStart: () => {},
  showStart: () => {},
  forkSame: () => {},
  restartPreparation: () => {
    const draft = useDraftExecutionStore.getState().drafts[workspacePath];
    if (!draft.creationEnvelope) throw new Error("missing fixture creation request");
    useDraftExecutionStore
      .getState()
      .begin(
        workspacePath,
        draft.creationEnvelope.commandId,
        false,
        { mode: "worktree" },
        draft.creationEnvelope,
      );
  },
};
services.worktreeService = {
  getBinding: async () => structuredClone(fixture.preparation),
  prepare: async () => {
    fixture.preparation!.status = "cancelled";
    fixture.preparation!.preparation!.stage = "cancelled";
    return structuredClone(fixture.preparation);
  },
} as unknown as IServiceAccessor["worktreeService"];
services.settingService.update = async (patch) => {
  fixture.updates.push(patch);
  if (patch.desktopPetDisplayMode)
    localStorage.setItem("fixture-pet-display", patch.desktopPetDisplayMode);
};
services.settingService.get = async () =>
  ({
    localProjects: [],
    desktopPetDisplayMode: petDisplayModeSchema.parse(
      localStorage.getItem("fixture-pet-display") ?? "all",
    ),
  }) as AppSettings;
Object.assign(globalThis, { __sendFixture: fixture });

function snapshot(sessionId: string): ConversationSnapshot {
  return {
    sessionId,
    meta: { title: "", titleSource: "default" },
    logEpoch: "fixture",
    control: { phase: "completedSuccess", canStop: false, lastError: null },
    inputRouting: { mode: "startNow" },
    config: {
      mode: "build",
      provider: "custom",
      model: "demo",
      modelSelection,
      thought: "high",
      thoughtLevels: [],
      followupMode: "queue",
    },
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], autoDrain: true },
    pendingCommands: [],
    pendingInteractions: [],
    backgroundWorks: [],
    rows: { window: [], totalCount: 0, firstRowId: null },
    goal: null,
    plan: null,
    subagents: { revision: 0, childSessionIds: [], running: [], endedTotal: 0 },
  } as unknown as ConversationSnapshot;
}

function WorkflowOwnerRecoveryFixture() {
  const [alternate, setAlternate] = useState(false);
  const [fixture] = useState(() => {
    const sessionId = "owner-recovery-session";
    persistV4ComposerDraft(workspacePath, undefined, sessionId, { text: "Existing draft" });
    const requests: boolean[] = [];
    const commands: CommandEnvelope[] = [];
    const bindingChanged = query.has("binding-changed");
    const checkoutRecovery = query.has("checkout-recovery") || bindingChanged;
    const switches: string[] = [];
    let checkoutChanged = checkoutRecovery;
    let logEpoch = "observed";
    let onFrame: Parameters<ConversationTransport["onFrame"]>[0] = () => {};
    const sendCommand: V4ConversationContextValue["sendCommand"] = async (envelope) => {
      commands.push(envelope);
      if (checkoutChanged && envelope.type === "sendText") {
        if (bindingChanged) {
          checkoutChanged = false;
          return {
            commandId: envelope.commandId,
            status: "rejected",
            revisionAtDecision: 1,
            reasonCode: "guard.worktreeBinding.branch-changed",
            message:
              "Worktree ownership or branch has changed: expected task/example, found feature/new",
          };
        }
        return {
          commandId: envelope.commandId,
          status: "rejected",
          revisionAtDecision: 1,
          reasonCode: "SOURCE_CHECKOUT_CHANGED",
          message: `Failed to resume persisted session ${sessionId}: Git checkout changed from feat/login to main. This session uses feat/login. (fault.subscribe.resumeFailed)`,
        };
      }
      if (envelope.type === "adoptSourceCheckout") checkoutChanged = false;
      return { commandId: envelope.commandId, status: "accepted", revisionAtDecision: 1 };
    };
    const transport: Pick<
      ConversationTransport,
      | "subscribe"
      | "activate"
      | "unsubscribe"
      | "onFrame"
      | "onAssemblyFault"
      | "onRuntimeRestart"
      | "plans"
      | "rowsRange"
    > = {
      subscribe: async ({ topic, retryWorkflowExecution }) => {
        const targetSessionId = topic.slice("conversation/".length);
        if (query.has("reading-preview") && targetSessionId === sessionId) {
          Reflect.set(globalThis, "__readingSubscribeStarted", true);
          await Reflect.get(globalThis, "__readingGate");
        }
        const retry = Boolean(retryWorkflowExecution);
        requests.push(retry);
        const subscriptionId = `owner-${requests.length}`;
        logEpoch = retry ? "restored" : "observed";
        const current = snapshot(targetSessionId);
        const live = query.has("reading-live");
        const longHistory = query.has("reading-long") && targetSessionId === sessionId;
        const tailRows: ConversationRow[] = longHistory
          ? Array.from({ length: 60 }, (_, index) => {
              const turn = Math.floor(index / 2);
              const base = {
                rowId: index + 1,
                turnId: `cold-${turn}`,
                createdAt: index,
                createdAtSeq: index,
              };
              return index % 2 === 0
                ? {
                    ...base,
                    kind: "userInput",
                    origin: "realUser",
                    text: `History question ${turn}`,
                  }
                : {
                    ...base,
                    kind: "assistantText",
                    state: "complete",
                    text:
                      (index === 59 ? "Latest reply starts here" : `History reply ${turn}`) +
                      "\n\n" +
                      "Body paragraph.\n\n".repeat(45) +
                      (index === 59 ? "Latest reply ends here" : "End of history reply"),
                  };
            })
          : [];
        const history = {
          ...current,
          protocolVersion: 1 as const,
          control: {
            ...current.control,
            ...(live ? { phase: "running" as const } : {}),
            sessionEnded: !live,
            stopState: "idle" as const,
            stopTargetKind: "none" as const,
            activeWorks: [],
            apiRetry: null,
          },
          availability: {
            fork: { allowed: true as const },
            compact: { allowed: true as const },
            switchModelConfig: { allowed: true as const },
            setFollowupMode: { allowed: true as const },
            queueEdit: { allowed: true as const },
            sendQueuedNow: { allowed: true as const },
            pauseGoal: { allowed: true as const },
            resumeGoal: { allowed: true as const },
          },
          ...(retry || checkoutRecovery
            ? {}
            : worktreeRecovery
              ? { worktreeRecoveryRequired: "Member worktree is missing." }
              : { workflowOwnerUnavailable: "owner_unknown" as const }),
          logEpoch,
          seq: 1,
          revision: 1,
          rows: {
            window: [
              {
                kind: "userInput",
                rowId: 1,
                entityId: "saved",
                turnId: "saved",
                createdAt: 1000,
                createdAtSeq: 1,
                origin: "realUser",
                text:
                  targetSessionId === sessionId ? "Saved session message" : "Second session only",
              },
              ...(query.has("reading-work")
                ? [
                    {
                      kind: "toolCall",
                      toolCallId: "todo",
                      toolName: "TodoWrite",
                      inputText: "",
                      status: "success",
                      input: {
                        todos: [{ content: "Verify release baseline", status: "in_progress" }],
                      },
                    },
                    {
                      kind: "assistantText",
                      text: "Checking the baseline before the release.",
                      state: "complete",
                    },
                    query.has("rules-deferred")
                      ? {
                          kind: "toolCall",
                          toolCallId: "deferred-edit",
                          toolName: "Edit",
                          status: "error",
                          inputText: "",
                          input: { file_path: "fixture.md", old_string: "a", new_string: "b" },
                          error: {
                            code: "fault.runtime.toolFailed",
                            message:
                              "The target directory instructions have just been loaded. Review them in the next request before deciding whether to call this tool again.",
                          },
                        }
                      : {
                          kind: "toolCall",
                          toolCallId: "check",
                          toolName: "Bash",
                          status: "error",
                          inputText: "",
                          input: { description: "Main worktree regression" },
                          error: { code: "test", message: "Checks failed" },
                          output: { text: "fixture check exit: 1" },
                        },
                    ...(live
                      ? [
                          {
                            kind: "toolCall",
                            toolCallId: "todo-tag",
                            toolName: "TodoWrite",
                            inputText: "",
                            status: "success",
                            input: {
                              todos: [
                                { content: "Verify release baseline", status: "completed" },
                                { content: "Verify published tag", status: "in_progress" },
                              ],
                            },
                          },
                        ]
                      : []),
                    {
                      kind: "toolCall",
                      toolCallId: "verify",
                      toolName: "Bash",
                      status: live ? "running" : "success",
                      inputText: "",
                      input: {
                        description: "Read back tag",
                        command: "node scripts/verify-release.mjs --tag",
                      },
                    },
                    {
                      kind: "assistantText",
                      text: "Release verification finished.",
                      state: "complete",
                      actions: { canFork: true },
                    },
                  ]
                    .filter((row) => !live || row.text !== "Release verification finished.")
                    .map((row, index) => ({
                      ...row,
                      rowId: index + 2,
                      turnId: "saved",
                      entityId: "work-" + index,
                      createdAt: (index + 2) * 1000,
                      createdAtSeq: index + 2,
                    }))
                : []),
            ] as ConversationRow[],
            totalCount: query.has("reading-work") ? 6 : 1,
            firstRowId: 1,
          },
        };
        if (longHistory) {
          history.rows = { window: tailRows, totalCount: tailRows.length, firstRowId: 1 };
        }
        if (live && query.has("reading-work")) {
          const tag = history.rows.window.at(-1);
          if (tag?.kind !== "toolCall") throw new Error("Missing fixture tag verification");
          type ReadingRow = Extract<ConversationRow, { kind: "reasoning" | "toolCall" }>;
          let active: ReadingRow = tag;
          let seq = history.seq;
          const appendWork = (next: ReadingRow) => {
            onFrame({
              topic,
              subscriptionId,
              fromSeq: seq,
              toSeq: seq + 2,
              sentAt: Date.now(),
              payload: {
                kind: "deltas",
                deltas: [
                  {
                    op: "row.upserted",
                    row:
                      active.kind === "reasoning"
                        ? { ...active, state: "complete" }
                        : { ...active, status: "success" },
                  },
                  { op: "row.appended", row: next },
                ],
              },
            });
            seq += 2;
            active = next;
          };
          const nextRow = () => ({
            turnId: "saved",
            rowId: active.rowId + 1,
            createdAt: (active.rowId + 1) * 1000,
            createdAtSeq: active.rowId + 1,
          });
          Reflect.set(globalThis, "__thinkReadingWork", () => {
            appendWork({
              ...nextRow(),
              kind: "reasoning",
              entityId: "reason-about-tag",
              state: "streaming",
              text: "Considering the next verification step.",
            });
          });
          Reflect.set(globalThis, "__advanceReadingWork", () => {
            appendWork({
              ...tag,
              ...nextRow(),
              entityId: "mirror",
              toolCallId: "mirror",
              input: {
                description: "Verify release mirror",
                command: "node scripts/verify-release.mjs --mirror",
              },
            });
          });
          Reflect.set(globalThis, "__finishReadingWork", () => {
            if (active.kind !== "toolCall") throw new Error("Missing fixture mirror verification");
            onFrame({
              topic,
              subscriptionId,
              fromSeq: seq,
              toSeq: seq + 3,
              sentAt: Date.now(),
              payload: {
                kind: "deltas",
                deltas: [
                  { op: "row.upserted", row: { ...active, status: "success" } },
                  {
                    op: "row.appended",
                    row: {
                      ...nextRow(),
                      kind: "assistantText",
                      entityId: "done",
                      state: "complete",
                      text: "Live verification finished.",
                    },
                  },
                  {
                    op: "state.updated",
                    patch: {
                      control: {
                        ...history.control,
                        phase: "completedSuccess",
                        sessionEnded: true,
                      },
                    },
                  },
                ],
              },
            });
          });
        }
        // 让浏览器直接消费真实 CLI 投影的快照和增量，测试端只补订阅信封。
        // 子会话可同时订阅；父会话的快照与增量入口只绑定自己的 topic。
        const projected: ConversationSnapshot | undefined =
          targetSessionId === sessionId
            ? Reflect.get(globalThis, "__initialProjectedSnapshot")
            : undefined;
        if (projected) {
          Reflect.set(
            globalThis,
            "__deliverProjectedDeltas",
            (fromSeq: number, toSeq: number, deltas: ConversationDelta[]) =>
              onFrame({
                topic,
                subscriptionId,
                fromSeq,
                toSeq,
                sentAt: Date.now(),
                payload: { kind: "deltas", deltas },
              }),
          );
        }
        const initial = projected ?? history;
        setTimeout(
          () =>
            onFrame(
              {
                topic,
                subscriptionId,
                fromSeq: 0,
                toSeq: initial.seq,
                sentAt: Date.now(),
                payload: { kind: "snapshot", snapshot: initial },
              },
              { deliveryKind: "initial" },
            ),
          0,
        );
        return { ack: { subscriptionId, logEpoch, mode: "snapshot" } };
      },
      activate: () => {},
      unsubscribe: async () => {},
      onFrame: (listener) => {
        onFrame = listener;
        return () => {
          onFrame = () => {};
        };
      },
      onAssemblyFault: () => () => {},
      onRuntimeRestart: () => () => {},
      plans: async () => ({ plans: [], atSeq: 1, atLogEpoch: logEpoch }),
      rowsRange: async (params) => {
        const allRows = Reflect.get(globalThis, "__projectedHistoryRows") as
          | ConversationRow[]
          | undefined;
        const log = Reflect.get(globalThis, "__projectedRowsRangeRequests") as
          | unknown[]
          | undefined;
        log?.push(params);
        if (!allRows) {
          return { rows: [], atSeq: 1, atRevision: 1, atLogEpoch: logEpoch, hasMore: false };
        }
        const beforeRowId = params.beforeRowId ?? Number.POSITIVE_INFINITY;
        const eligible = allRows.filter((row) => row.rowId < beforeRowId);
        const start = Math.max(0, eligible.length - params.limit);
        return {
          rows: eligible.slice(start),
          atSeq: 1,
          atRevision: 1,
          atLogEpoch: logEpoch,
          hasMore: start > 0,
        };
      },
    };
    const layer = new SessionDataLayer({ transport: transport as ConversationTransport });
    return {
      sessionId,
      requests,
      commands,
      switches,
      services: {
        ...services,
        ...(checkoutRecovery
          ? {
              gitService: {
                ...services.gitService,
                refresh: async () => ({ summary: null }),
                switchBranch: async ({ targetBranchName }: { targetBranchName: string }) => {
                  switches.push(targetBranchName);
                  checkoutChanged = false;
                  return {
                    ok: true,
                    action: "switch",
                    branchName: targetBranchName,
                    didChange: true,
                  };
                },
              },
            }
          : {}),
        ...(query.has("reading-preview")
          ? {
              lcodeTaskService: {
                ...services.lcodeTaskService,
                getTaskMeta: async ({
                  taskId,
                  indexOnly,
                }: {
                  taskId: string;
                  indexOnly?: boolean;
                }) => {
                  if (indexOnly) Reflect.set(globalThis, "__readingIndexRequested", true);
                  return {
                    taskId,
                    workspacePath,
                    readingExcerpt: {
                      kind: query.has("legacy-excerpt") ? "history" : "reply",
                      request: "Last saved question",
                      text:
                        taskId === sessionId ? "Indexed fixture message" : "Second session only",
                    },
                  };
                },
              },
            }
          : {}),
        modelSelectionService: {
          getView: async () => ({ ...view, effectiveSelection: modelSelection }),
          onDidChange: () => ({ dispose() {} }),
        },
      } as IServiceAccessor,
      context: {
        ...context,
        layer,
        sendCommand,
        workflowRuns: async () => ({ runs: [] }),
        onRuntimeRestart: transport.onRuntimeRestart,
      },
    };
  });
  Object.assign(globalThis, { __ownerRecovery: fixture });
  return (
    <main className="flex h-dvh flex-col">
      <ServiceProvider services={fixture.services}>
        <V4ConversationContext value={fixture.context}>
          {query.has("reading-switch") && (
            <button onClick={() => setAlternate(true)}>Switch saved session</button>
          )}
          {query.has("reading-long") && (
            <button
              onClick={() =>
                useConversationShareSelectionStore.getState().setScope(fixture.sessionId, "partial")
              }
            >
              Select turns to share
            </button>
          )}
          {FixtureSessionPane ? (
            <FixtureSessionPane
              paneId="owner-fixture"
              sessionId={alternate ? "alternate-session" : fixture.sessionId}
              workspacePath={workspacePath}
            />
          ) : null}
        </V4ConversationContext>
      </ServiceProvider>
    </main>
  );
}

function App() {
  return (
    <DesktopPetProvider>
      <ConversationSendFixture />
    </DesktopPetProvider>
  );
}

function ConversationSendFixture() {
  const [modelReadError, setModelReadError] = useState(query.has("modelReadError"));
  const [dropTarget, setDropTarget] = useState<ConversationDropTargetController | null>(null);
  const referenceDrag = query.has("sessionReference");
  useSessionReferenceDragFixture(referenceDrag, dropTarget);
  Object.assign(fixture, {
    newTask: () =>
      useLCodeSessionStore
        .getState()
        .startDraft(workspacePath, undefined, undefined, { resetDraft: true }),
  });
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [activity, setActivity] = useState<{ phase: SessionPhase; pending: boolean }>({
    phase: "completedSuccess",
    pending: false,
  });
  const [projectionStatus, setProjectionStatus] = useState<ConversationStoreStatus>("live");
  fixture.activity = (phase, pending = false) => setActivity({ phase, pending });
  fixture.projectionStatus = setProjectionStatus;
  const [petDetails, setPetDetails] = useState<
    Partial<Pick<ConversationSnapshot, "meta" | "rows" | "plan">>
  >({});
  fixture.petDetails = (patch) => setPetDetails((current) => ({ ...current, ...patch }));
  const [quickReply, setQuickReply] = useState("");
  fixture.selectSession = setSessionId;
  const [quickWorkspacePath, setQuickWorkspacePath] = useState(workspacePath);
  fixture.selectQuickWorkspace = setQuickWorkspacePath;
  fixture.reply = setQuickReply;
  useEffect(() => {
    if (!query.has("quick")) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !shouldIgnoreEscapeForStopGeneration(event)) fixture.stops++;
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const [imageReady, setImageReady] = useState(false);
  Object.assign(fixture, { publishGeneratedImage: () => setImageReady(true) });
  const [messages, setMessages] = useState<string[]>([]);
  const [draft, setDraft] = useState<V4ComposerDraft>({
    text: "",
    updatedAt: 0,
    mode: "build",
    modelSelection,
  });
  Object.assign(fixture, { referenceDraft: () => draft });
  const [error, setError] = useState<string | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  fixture.hideStart = () => setHasOlder(true);
  fixture.showStart = () => setHasOlder(false);
  fixture.forkSame = () => {
    fixture.preparation!.taskId = "parent-session";
    setSessionId("child-same");
  };
  const executionDraft = useDraftExecutionStore((state) => state.drafts[workspacePath]);
  const preparing = !sessionId && hasDraftWorktreePreparation(executionDraft);
  const rows = useMemo(
    () =>
      [
        ...messages.map((text, index) => ({
          kind: "userInput",
          rowId: index + 1,
          turnId: `turn-${index}`,
          text,
          createdAt: index,
          origin: "realUser",
        })),
        ...(imageGeneration && messages.length
          ? [
              {
                kind: "turnHeader",
                rowId: messages.length + 1,
                turnId: `turn-${messages.length - 1}`,
                origin: "userInput",
                state: activity.phase,
                startedAt: messages.length,
                createdAt: messages.length,
              },
            ]
          : []),
        ...(imageReady
          ? [
              {
                kind: "assistantText",
                rowId: messages.length + 2,
                turnId: `turn-${messages.length - 1}`,
                createdAt: messages.length,
                state: activity.phase === "running" ? "streaming" : "complete",
                text: "![Image](lcode-artifact://existing-session/fixture-image)",
              },
            ]
          : []),
      ] as ConversationRow[],
    [activity.phase, imageReady, messages],
  );
  const rowContext = useMemo(
    () => ({
      workspacePath,
      theme: "system" as const,
      codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
      ...(imageGeneration && sessionId
        ? {
            sessionId,
            readAttachment: async () => ({
              mediaType: "image/png",
              url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4kaIBAANMAVWFo0XSAAAAAElFTkSuQmCC",
            }),
          }
        : {}),
    }),
    [sessionId],
  );
  const initialSlot = useMemo(
    () =>
      sessionId && fixture.preparation ? (
        <SessionWorktreePreparation workspacePath={workspacePath} sessionId={sessionId} />
      ) : undefined,
    [sessionId],
  );
  const config = useMemo(
    () => ({ mode: draft.mode, modelSelection: draft.modelSelection }),
    [draft.mode, draft.modelSelection],
  );
  const state = useMemo(() => {
    if (!sessionId) return null;
    const current = snapshot(sessionId);
    Object.assign(current, petDetails);
    current.control.phase = activity.phase;
    current.pendingInteractions = activity.pending
      ? [
          {
            interactionId: "fixture-permission",
            kind: "permission",
            anchorRowId: null,
            createdAt: 1,
            payload: {
              kind: "permission",
              toolCallId: "fixture-tool",
              toolName: "fixture",
              summary: "Fixture permission",
              detail: null,
              options: [],
            },
          },
        ]
      : [];
    return remoteProviders
      ? {
          ...current,
          config: {
            ...current.config,
            provider: draft.modelSelection!.providerId,
            model: draft.modelSelection!.modelId,
            modelSelection: draft.modelSelection!,
          },
        }
      : current;
  }, [sessionId, draft.modelSelection, activity, petDetails]);
  const updateContent = useCallback(
    (content: Pick<V4ComposerDraft, "text" | "editorStateJson" | "mention">) => {
      setDraft((current) =>
        current.text === content.text &&
        current.editorStateJson === content.editorStateJson &&
        current.mention === content.mention
          ? current
          : { ...current, editorStateJson: undefined, mention: undefined, ...content },
      );
    },
    [],
  );
  const replaceDraft = useCallback(
    (replacement: Omit<V4ComposerDraft, "updatedAt">) =>
      setDraft({ ...replacement, updatedAt: Date.now() }),
    [],
  );
  const failureBridge = useGitFailureComposerBridge(
    workspacePath,
    undefined,
    sessionId,
    query.has("handoff"),
  );
  const composer = (
    <ConversationComposer
      centered={!sessionId && !preparing}
      workspacePath={workspacePath}
      workspaceIdentity={remoteAttachments ? "remote-fixture-folder" : undefined}
      remoteSessionId={remoteAttachments ? "remote-folder-session" : undefined}
      sessionReferenceDropEnabled={referenceDrag}
      onDropTargetControllerChange={
        remoteAttachments || query.has("quick") || referenceDrag ? setDropTarget : undefined
      }
      executionWorkspacePath={worktree ? "/fixture/worktrees/task" : workspacePath}
      executionSourceFolderPaths={worktree ? ["/fixture/worktrees/task"] : [workspacePath]}
      sessionId={sessionId}
      externalTextInsertRequest={failureBridge.request}
      onExternalTextInsertApplied={failureBridge.consume}
      snapshot={state}
      draftMode={!sessionId}
      draftConfig={config}
      composerDraft={draft}
      updateComposerContent={updateContent}
      replaceComposerDraft={replaceDraft}
      createSubmissionFromComposer={() => createComposerSubmissionConfig(config, view)}
      submissionReady={
        createComposerSubmissionConfig(config, view) !== null &&
        !(!sessionId && Boolean(executionDraft?.requestId || executionDraft?.error))
      }
      // 与真实 pane 一致：准备门禁只阻止再次发送，编辑下一条草稿仍可用。
      disabled={false}
      modelSelectionView={modelReadError ? null : view}
      modelSelectionState={
        modelReadError
          ? { status: "error", error: new Error("model read failed") }
          : { status: "ready", view }
      }
      modelSelectionReload={() => setModelReadError(false)}
      attachmentPut={async (params, options) => {
        fixture.uploads.push(params);
        options?.onProgress?.({ phase: "committing", uploadedBytes: 1, totalBytes: 1 });
        return { ref: "artifact://fixture-pasted-image" };
      }}
      onSendText={async (text, options) => {
        fixture.calls.push({ text, options });
        let preparingId: string | undefined;
        if (worktree && !sessionId && fixture.prepare) {
          const envelope = createCommandEnvelope({
            type: "createSession",
            sessionId: null,
            payload: {
              workspaceId: workspacePath,
              execution: { mode: "worktree" },
              firstInput: { text },
            },
          });
          preparingId = envelope.commandId;
          fixture.preparation = {
            id: "prepared-binding",
            taskId: "created-session",
            requestId: preparingId,
            originalWorkspacePath: workspacePath,
            workspacePath: "/fixture/worktrees/task",
            checkoutPath: "/fixture/worktrees/task",
            branch: "lcode/task-聊天区首发",
            targetBranch: "main",
            status: "preparing",
            preparation: {
              stage: "environment",
              activeStep: "environment",
              log: "Preparing workspace\nChecking out files\nInstalling dependencies\n",
              logTruncated: false,
              environmentSource: "detected",
              cancelRequested: false,
            },
          } as unknown as WorktreeBinding;
          useDraftExecutionStore
            .getState()
            .begin(workspacePath, preparingId, false, { mode: "worktree" }, envelope);
        }
        if (fixture.hold)
          await new Promise<void>((resolve) => {
            fixture.release = resolve;
          });
        if (fixture.fail || fixture.preparation?.status === "cancelled") {
          if (preparingId)
            useDraftExecutionStore
              .getState()
              .settle(workspacePath, preparingId, "worktreePreparationFailed");
          setError("fixture-send-failed");
          throw new Error("fixture-send-failed");
        }
        if (preparingId) useDraftExecutionStore.getState().reset(workspacePath);
        setSessionId((current) => current ?? "created-session");
        setMessages((current) => [...current, text]);
      }}
      onStop={() => {
        fixture.stops++;
      }}
      onSelectModel={(providerId, modelId) => {
        if (remoteProviders || modelEmphasis || imageGeneration)
          setDraft((current) => ({
            ...current,
            modelSelection: { ...current.modelSelection!, providerId, modelId },
          }));
      }}
      onSelectThought={(reasoningLevel, modelContext) => {
        // 思考控件需写入真实夹具草稿，空回调无法验证下一次 Submission 冻结的档位。
        setDraft((current) => ({
          ...current,
          modelSelection: updateDraftModelSelectionOption(
            current,
            modelContext,
            "reasoningLevel",
            reasoningLevel,
          ),
        }));
      }}
      onSelectSpeed={(speed, modelContext) => {
        setDraft((current) => ({
          ...current,
          modelSelection: updateDraftModelSelectionOption(current, modelContext, "speed", speed),
        }));
      }}
      onSwitchMode={() => {}}
    />
  );
  return (
    <main
      data-session-reference-phase={referenceDrag ? (dropTarget?.phase ?? "idle") : undefined}
      className="@container/conversation flex h-dvh max-w-full flex-col bg-background text-foreground"
      onDragOver={dropTarget?.onDragOver}
      onDragLeave={dropTarget?.onDragLeave}
      onDrop={dropTarget?.onDrop}
    >
      {previewWidth >= 300 && previewWidth <= 760 ? (
        <style>{`.chat-composer-region { max-width: ${previewWidth}px; margin-inline: auto; }`}</style>
      ) : null}
      {query.has("handoff") && !query.has("preparationFailure") ? (
        <GitFailureAction
          workspacePath={workspacePath}
          sessionId={sessionId ?? undefined}
          context={{
            phase: "merge",
            workspacePath: "/fixture/worktrees/task",
            targetBranch: "L-GO",
            targetPath: "/fixture/origin",
            candidatePath: "/fixture/candidate",
            error: "conflict: src/button.ts:12",
            files: ["src/button.ts"],
            ...(query.has("environmentFailure")
              ? {
                  environmentError: {
                    code: "dependency-install-failed" as const,
                    stage: "preparingDependencies" as const,
                    retryable: true,
                    message: "fixture environment preparation failed",
                    diagnostic: {
                      environmentId: "a".repeat(32),
                      purpose: "worktree" as const,
                      revision: 2,
                      manifestDigest: "fixture-manifest",
                      command: "pnpm install",
                      exitCode: 1,
                      stderrTail: "token=fixture-private",
                      paths: ["/fixture/worktrees/task"],
                    },
                  },
                }
              : {}),
          }}
        />
      ) : null}
      <aside data-testid="session-list">{sessionId ?? ""}</aside>
      {sessionId && fixture.preparation ? (
        <WorktreeManagementActions
          workspacePath={workspacePath}
          sessionId={sessionId}
          busy={false}
        />
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <div data-testid="sent-messages" className="flex min-h-0 flex-1 flex-col">
        <ConversationTimeline
          rows={rows}
          totalCount={rows.length}
          sessionKey={sessionId ?? "draft"}
          rowContext={rowContext}
          sessionPhase={imageGeneration ? activity.phase : undefined}
          imageGenerationPending={
            imageGeneration &&
            activity.phase === "running" &&
            draft.modelSelection?.modelId === "gpt-image-2"
          }
          canLoadOlder={hasOlder}
          bottomDock={
            query.has("quick") ? (
              <QuickConversationSurface
                key={quickWorkspacePath}
                workspacePath={quickWorkspacePath}
                workspaceIdentity={remoteAttachments ? "remote-fixture-folder" : undefined}
                remoteSessionId={remoteAttachments ? "remote-folder-session" : undefined}
                sessionId={sessionId}
                petActivity={currentSessionPetSummary(sessionId, {
                  status: projectionStatus,
                  snapshot: state,
                })}
                title={sessionId ?? undefined}
                latestReply={quickReply}
                onSelectSession={setSessionId}
                onStartDraft={() => setSessionId(null)}
                dropController={dropTarget}
              >
                {composer}
              </QuickConversationSurface>
            ) : (
              composer
            )
          }
          centerEmptyStateWithDock={!sessionId && !preparing}
          emptyState={
            !sessionId && !preparing ? <p data-testid="fixture-welcome">Welcome</p> : null
          }
          headerSlot={
            preparing ? <DraftWorktreeConversation workspacePath={workspacePath} /> : null
          }
          initialUserInputSlot={initialSlot}
        />
      </div>
    </main>
  );
}

function TimelineDepthFixture() {
  const allRows = useMemo(() => {
    const rows: ConversationRow[] = [];
    for (let turn = 0; turn < 84; turn += 1) {
      const rowId = turn * 4 + 1;
      const base = { turnId: `turn-${turn}`, createdAt: turn, createdAtSeq: turn };
      rows.push(
        { ...base, rowId, kind: "userInput", origin: "realUser", text: `Question ${turn}` },
        {
          ...base,
          rowId: rowId + 1,
          kind: "reasoning",
          text: `Reasoning ${turn} `.repeat(20),
          state: "complete",
        },
        {
          ...base,
          rowId: rowId + 2,
          kind: "toolCall",
          toolCallId: `tool-${turn}`,
          toolName: "Bash",
          status: "success",
          inputText: `command-${turn}`,
        },
        {
          ...base,
          rowId: rowId + 3,
          kind: "assistantText",
          text: `Answer ${turn} `.repeat(30),
          state: "complete",
        },
      );
    }
    return rows;
  }, []);
  const [visibleCount, setVisibleCount] = useState(60);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [pagination] = useState(() => ({
    requests: [] as number[],
    holdNext: false,
    release: null as (() => void) | null,
  }));
  const [session, setSession] = useState("first");
  const [mixedMode, setMixedMode] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [revision, setRevision] = useState(0);
  const [findState, setFindState] = useState({ matchCount: 0, activeIndex: -1 });
  // 合成高/短混排多轮（34 轮：尾部多为紧凑短轮，上方穿插长正文轮），用于回归切回贴底时的未测量边界震荡。
  const mixedRows = useMemo(() => {
    const built: ConversationRow[] = [];
    for (let turn = 0; turn < 34; turn += 1) {
      const rowId = turn * 2 + 1;
      const base = { turnId: `mixed-turn-${turn}`, createdAt: turn, createdAtSeq: turn };
      const tall =
        turn === 0 ||
        turn === 5 ||
        turn === 16 ||
        turn === 17 ||
        turn === 18 ||
        turn === 20 ||
        turn === 28;
      built.push(
        { ...base, rowId, kind: "userInput", origin: "realUser", text: `Mixed question ${turn}` },
        {
          ...base,
          rowId: rowId + 1,
          kind: "assistantText",
          text: tall
            ? `Tall mixed reply ${turn}\n\n${"Paragraph block with mixed markdown height. ".repeat(65)}`
            : `Short reply ${turn}`,
          state: "complete",
        },
      );
    }
    return built;
  }, []);
  const rows = mixedMode
    ? mixedRows
    : allRows.slice(-visibleCount).map((row) => ({
        ...row,
        ...(revision ? { createdAtSeq: revision } : {}),
        ...(revision && row.kind === "assistantText"
          ? { text: `${row.text}\n\nMeasurement growth ${"Long history paragraph. ".repeat(240)}` }
          : {}),
      }));
  const rowContext = useMemo(
    () => ({
      workspacePath,
      theme: "system" as const,
      codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    }),
    [],
  );
  const handleFindMatchStateChange = useCallback(
    (next: { matchCount: number; activeIndex?: number }) =>
      setFindState({ matchCount: next.matchCount, activeIndex: next.activeIndex ?? -1 }),
    [],
  );
  const handleLoadOlder = useCallback(async () => {
    pagination.requests.push(60);
    setLoadingOlder(true);
    if (pagination.holdNext) {
      pagination.holdNext = false;
      await new Promise<void>((resolve) => {
        pagination.release = resolve;
      });
      pagination.release = null;
    }
    setVisibleCount((count) => Math.min(allRows.length, count + 60));
    setLoadingOlder(false);
  }, [allRows.length, pagination]);
  Object.assign(globalThis, {
    __timelineDepthFixture: {
      state: () => ({ visibleCount, requests: pagination.requests.length, loadingOlder }),
      pageSizes: () => pagination.requests,
      holdNextPage: () => {
        pagination.holdNext = true;
      },
      releasePage: () => pagination.release?.(),
      findAll: () => setFindQuery("Question"),
      resetHistory: () => {
        setVisibleCount(60);
        setFindQuery("");
        pagination.requests.length = 0;
      },
      loadOlder: () => setVisibleCount((count) => Math.min(allRows.length, count + 60)),
      loadAll: () => setVisibleCount(allRows.length),
      switchSession: () => setSession((current) => (current === "first" ? "second" : "first")),
      enterMixedOscillationSession: () => {
        setMixedMode(true);
        setSession("mixed-oscillation");
      },
      leaveMixedOscillationSession: () => {
        setMixedMode(false);
        setSession("first");
      },
      retry: () => {
        setMounted(false);
        requestAnimationFrame(() => setMounted(true));
      },
      resizeRows: () => setRevision((current) => current + 1),
    },
  });
  return (
    <main className="@container/conversation flex h-dvh flex-col">
      <output data-testid="timeline-depth-find-count">{findState.matchCount}</output>
      {mounted ? (
        <ConversationTimeline
          rows={rows}
          totalCount={mixedMode ? mixedRows.length : allRows.length}
          sessionKey={session}
          scrollMemoryKey={`timeline-depth:${session}`}
          rowContext={rowContext}
          canLoadOlder={mixedMode ? false : visibleCount < allRows.length}
          loadingOlder={loadingOlder}
          onLoadOlder={handleLoadOlder}
          conversationFindQuery={findQuery}
          conversationFindActiveIndex={findState.activeIndex}
          onConversationFindMatchStateChange={handleFindMatchStateChange}
          sessionPhase="completedSuccess"
        />
      ) : null}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <RemoteBrowserNavigationScopeContext.Provider
    value={query.has("remoteControl") ? "fixture-remote-browser" : undefined}
  >
    <ServiceProvider services={services}>
      <PlatformProvider platform={composerPlatform}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={query.has("english") ? "en-US" : "zh-CN"}>
            <TooltipProvider>
              <V4ConversationContext value={context}>
                {ShareTimeline ? (
                  <ShareTimeline
                    rows={[
                      {
                        kind: "userInput",
                        rowId: 1,
                        turnId: "text-only",
                        createdAt: 1,
                        createdAtSeq: 1,
                        origin: "realUser",
                        text: "分享的用户消息",
                      },
                      {
                        kind: "userInput",
                        rowId: 2,
                        turnId: "attachment-only",
                        createdAt: 2,
                        createdAtSeq: 2,
                        origin: "realUser",
                        text: "",
                        attachments: [
                          {
                            ref: "fixture-report",
                            fileName: "report.txt",
                            mime: "text/plain",
                            bytes: 24,
                          },
                        ],
                      },
                    ]}
                  />
                ) : ownerRecovery ? (
                  <WorkflowOwnerRecoveryFixture />
                ) : projectless ? (
                  <ProjectlessSendFixture />
                ) : query.has("petDisplaySettings") ? (
                  <div className="flex h-dvh min-w-0">
                    <aside className="w-72 shrink-0 p-3">
                      <PetSettingsSection />
                    </aside>
                    <div className="min-w-0 flex-1">
                      <App />
                    </div>
                  </div>
                ) : query.has("petSettings") ? (
                  <PetSettingsSection />
                ) : query.has("retrySessions") ? (
                  <RoutingRetrySessionsFixture />
                ) : query.has("pipelineRows") ? (
                  <PipelineRowsFixture />
                ) : query.has("timelineDepth") ? (
                  <TimelineDepthFixture />
                ) : query.has("permissionSwitch") ? (
                  <PermissionModeFixture view={view} existing={existing} />
                ) : (
                  <App />
                )}
              </V4ConversationContext>
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </PlatformProvider>
    </ServiceProvider>
  </RemoteBrowserNavigationScopeContext.Provider>,
);
