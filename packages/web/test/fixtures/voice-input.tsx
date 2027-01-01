import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, IVoiceInputService } from "@lcode/services";
import { appSettingsSchema, type IPlatformService } from "@lcode/shared";
import { ArrowUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { ChatPromptEditor } from "@/features/composer/editor/ChatPromptEditor.js";
import type { LexicalChatInputHandle } from "@/features/composer/LexicalChatInput.js";
import {
  VoiceInputAdapterProvider,
  VoiceHostProvider,
} from "@/features/voice-input/model/VoiceInputAdapterContext.js";
import { useVoiceDictation } from "@/features/voice-input/composer/useVoiceDictation.js";
import { startVoiceAudioLevelMonitor } from "@/features/voice-input/composer/voiceAudioLevel.js";
import { VoiceInputInlinePreview } from "@/features/voice-input/composer/VoiceInputInlinePreview.js";
import { VoiceInputMicButton } from "@/features/voice-input/composer/VoiceInputMicButton.js";
import { VoiceInputStrip } from "@/features/voice-input/composer/VoiceInputStrip.js";
import { VoiceInputToolbarPill } from "@/features/voice-input/composer/VoiceInputToolbarPill.js";
import { useVoiceInputStore } from "@/features/voice-input/model/voiceInputStore.js";
import type {
  VoiceDictationEvent,
  VoiceDictationStartRequest,
  VoiceInputAdapter,
} from "@/features/voice-input/model/voiceInputTypes.js";
import { SessionConfigurationSection } from "@/features/settings/prompts-memory/SessionConfigurationSection.js";
import { addPendingSettingsSectionListener } from "@/features/settings/shell/model/settingsNavigation.js";
import { consumePendingSettingsCardTarget } from "@/features/settings/shell/model/settingsCardIntent.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { applyTheme } from "@/styles/useTheme.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
localStorage.setItem("lcode-locale-preference", params.get("locale") ?? "zh-CN");
const theme = params.get("theme") ?? "kraft";
applyTheme(theme === "light" ? "zai-light" : theme === "dark" ? "zai-dark" : "kraft");

useVoiceInputStore.getState().resetStoreForTests();

type ConfigWrite = Parameters<IVoiceInputService["saveConfig"]>;
const fixtureState = {
  saves: [] as ConfigWrite[],
  view: "composer" as "composer" | "settings",
  probedIds: [] as string[],
  frames: [] as { seq: number; length: number; sound: boolean }[],
  finished: false,
  hostStarts: 0,
  getUserMediaCalls: 0,
  sentTexts: [] as string[],
  activeRequest: null as VoiceDictationStartRequest | null,
  currentGeneration: 1,
  emitInterim: (text: string, seq = 1, generation?: number) => {
    const req = fixtureState.activeRequest;
    if (!req) return;
    req.onEvent({
      type: "interim",
      attemptId: req.attemptId,
      generation: generation ?? fixtureState.currentGeneration,
      seq,
      text,
    });
  },
  emitFallback: (reason: string, channelName = "Backup FunASR") => {
    const req = fixtureState.activeRequest;
    if (!req) return;
    fixtureState.currentGeneration += 1;
    req.onEvent({
      type: "fallback",
      attemptId: req.attemptId,
      generation: fixtureState.currentGeneration,
      channelId: "backup-funasr",
      channelName,
      reason,
    });
  },
  emitFinal: (text: string, seq = 99, generation?: number) => {
    const req = fixtureState.activeRequest;
    if (!req) return;
    req.onEvent({
      type: "final",
      attemptId: req.attemptId,
      generation: generation ?? fixtureState.currentGeneration,
      seq,
      text,
    });
  },
  emitLevel: (level: number) => {
    useVoiceInputStore.getState().patchDictation({ audioLevel: level });
  },
};

if (navigator.mediaDevices) {
  const original = navigator.mediaDevices.getUserMedia?.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    fixtureState.getUserMediaCalls += 1;
    if (original) return original(constraints);
    throw new Error("no media device in fixture");
  };
}

const mockAdapter: VoiceInputAdapter = {
  kind: "mock",
  async probeChannel(channel) {
    fixtureState.probedIds.push(channel.id);
    return { ok: true, latencyMs: channel.kind === "aiProvider" ? 312 : 84 };
  },
  async startDictation(request) {
    fixtureState.activeRequest = request;
    fixtureState.currentGeneration = 1;
    const primary = request.channels[0];
    request.onEvent({
      type: "ready",
      attemptId: request.attemptId,
      channelId: primary?.id ?? "mock-1",
      channelName: primary?.name ?? "Office FunASR",
      generation: 1,
      isBatchOnly: primary?.kind === "aiProvider",
    });
  },
  async finishDictation() {
    // 由测试通过 __voiceFixture.emitFinal() 显式控制定稿时机。
  },
  async cancelDictation() {
    fixtureState.activeRequest = null;
  },
  async downloadLocalModel(_modelId, onProgress) {
    onProgress({ status: "downloading", progress: 42 });
    return new Promise(() => {
      // 保持下载中状态，便于视觉截图和取消按钮验证。
    });
  },
  async cancelLocalModelDownload() {},
  async deleteLocalModel() {
    return { ok: true };
  },
};

const useMock = params.get("mode") !== "unattached";
const initialView = params.get("view") === "settings" ? "settings" : "composer";
fixtureState.view = initialView;

Object.assign(window, { __voiceFixture: fixtureState });

function VoiceFixtureApp() {
  const [view, setView] = useState<"composer" | "settings">(initialView);
  const [focusCard, setFocusCard] = useState(
    () => consumePendingSettingsCardTarget() === "voiceInput",
  );
  const [draftText, setDraftText] = useState("第一段草稿内容。");
  const inputApiRef = useRef<LexicalChatInputHandle | null>(null);

  const openSettings = useCallback(() => {
    fixtureState.view = "settings";
    setView("settings");
    setFocusCard(true);
  }, []);

  useEffect(() => {
    return addPendingSettingsSectionListener((section, detail) => {
      if (section === "configuration" && detail?.cardTarget === "voiceInput") {
        openSettings();
      }
    });
  }, [openSettings]);

  const dictation = useVoiceDictation({
    inputApiRef,
    workspaceKey: "/fixture/workspace",
    sessionId: null,
    draftRootScopeId: "__draft__",
    draftResetVersion: 0,
  });

  const handleSubmit = useCallback(
    (value: string) => {
      if (dictation.blocksSubmit) return false;
      fixtureState.sentTexts.push(value);
      return false;
    },
    [dictation.blocksSubmit],
  );

  return (
    <div className="min-h-screen bg-background p-4 text-foreground lg:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={view === "composer" ? "secondary" : "ghost"}
              data-testid="fixture-tab-composer"
              onClick={() => setView("composer")}
            >
              Composer
            </Button>
            <Button
              type="button"
              size="sm"
              variant={view === "settings" ? "secondary" : "ghost"}
              data-testid="fixture-tab-settings"
              onClick={() => setView("settings")}
            >
              Settings
            </Button>
          </div>
          <span
            className="font-mono text-ui-xs text-foreground-subtle"
            data-testid="fixture-draft-readout"
          >
            {draftText}
          </span>
        </div>

        <section className={view === "composer" ? "block" : "hidden"}>
          <div className="mx-auto max-w-2xl rounded-2xl border border-card-border bg-card p-3">
            <ChatPromptEditor
              workspacePath="/fixture/workspace"
              taskId={null}
              initialValue="第一段草稿内容。"
              placeholder="输入消息…"
              presentation="prompt-bar"
              enableMentionPanel={false}
              enableSlashPanel={false}
              submitLabel="发送"
              inputTestId="fixture-composer-input"
              inputApiRef={inputApiRef}
              onChange={setDraftText}
              onSubmit={handleSubmit}
              submitDisabled={dictation.blocksSubmit}
              predictionPaused={dictation.blocksSubmit}
              voiceOverlay={
                dictation.isActive && !draftText.trim() ? (
                  <VoiceInputInlinePreview state={dictation.state} />
                ) : undefined
              }
              voiceToolbarActions={
                dictation.isActive ? <VoiceInputToolbarPill state={dictation.state} /> : undefined
              }
              leadingActions={
                <span className="px-2 text-ui-xs text-foreground-subtle">完全访问 · 模型</span>
              }
              betweenCancelAndSubmitAction={
                dictation.enabled && (
                  <VoiceInputMicButton
                    active={dictation.isActive}
                    hasAvailableService={dictation.hasAvailableService}
                    onCancel={dictation.cancel}
                    onClick={() => {
                      if (!dictation.hasAvailableService) {
                        openSettings();
                        return;
                      }
                      dictation.handleMicClick();
                    }}
                  />
                )
              }
              voiceStrip={
                <VoiceInputStrip
                  state={dictation.state}
                  hasDraftText={Boolean(draftText.trim())}
                  onInsertConflictAtCursor={dictation.insertConflictAtCursor}
                  onDiscardConflict={dictation.discardConflict}
                  onAdoptPreview={dictation.adoptPreview}
                  onOpenSettings={openSettings}
                  onDismissError={dictation.dismissError}
                />
              }
              submitControl={
                dictation.isActive ? (
                  <></>
                ) : (
                  <Button
                    type="submit"
                    size="icon-md"
                    disabled={dictation.blocksSubmit}
                    data-testid="fixture-send-button"
                    aria-label="发送"
                    className="rounded-lg bg-brand text-foreground-inverse"
                  >
                    <ArrowUpIcon className="size-4" />
                  </Button>
                )
              }
            />
          </div>
        </section>

        <section className={view === "settings" ? "block" : "hidden"}>
          <SessionConfigurationSection
            workspaceTabs={[]}
            isDesktop={params.get("web") !== "1"}
            focusVoiceInputCard={focusCard}
            onVoiceInputFocusHandled={() => setFocusCard(false)}
            onReturnToComposer={() => setView("composer")}
          />
        </section>
      </div>
    </div>
  );
}

let receive: (event: VoiceDictationEvent) => void = () => {};
let fixtureSettings = appSettingsSchema.parse({});
let savedChannels: ConfigWrite[1] | undefined;
const stubServices = {
  voiceInputService: {
    getSnapshot: async () => ({
      schemaVersion: 1,
      revision: 1 + fixtureState.saves.length,
      localModels: [],
      isServerLocal: true,
      channels: savedChannels ?? [
        {
          id: "host-1",
          name: "Host test",
          kind: "funasr",
          enabled: true,
          configRevision: 1,
          probe: { status: "passed", testedRevision: 1 },
          remoteConsentAccepted: true,
          allowAsFallback: true,
          funasr: { url: "ws://127.0.0.1:3000" },
        },
      ],
    }),
    // 保留模拟调用供断言，快照只回传已配置状态，避免重开时读到虚构令牌。
    async saveConfig(...args: ConfigWrite) {
      fixtureState.saves.push(args);
      savedChannels = structuredClone(args[1]);
      const target = savedChannels.find((c) => c.id === args[2]?.channelId);
      if (target?.funasr) target.funasr.credentialConfigured = true;
      return this.getSnapshot();
    },
    onDidDictation(fn: typeof receive) {
      receive = fn;
      return {
        dispose() {
          receive = () => {};
        },
      };
    },
    onDidChangeVoice() {
      return { dispose() {} };
    },
    async startDictation(attemptId: string) {
      fixtureState.hostStarts++;
      receive({
        type: "ready",
        generation: 1,
        attemptId,
        channelId: "host-1",
        channelName: "Host test",
      });
    },
    async pushAudio(_id: string, seq: number, bytes: Uint8Array) {
      fixtureState.frames.push({
        seq,
        length: bytes.byteLength,
        sound: bytes.some((byte) => byte !== 0),
      });
    },
    async finishDictation(attemptId: string) {
      fixtureState.finished = true;
      receive({ type: "final", generation: 1, attemptId, text: "实际回填", seq: 1 });
    },
    async cancelDictation() {},
  },
  settingService: {
    get: async () => fixtureSettings,
    update: async (patch: Record<string, unknown>) => {
      fixtureSettings = appSettingsSchema.parse({ ...fixtureSettings, ...patch });
      return fixtureSettings;
    },
  },
  modelSelectionService: {
    getView: async () => ({
      revision: 1,
      providers: [
        { providerId: "workbuddy", providerName: "WorkBuddy AI", models: [], config: {} },
        { providerId: "openai", providerName: "OpenAI", models: [], config: {} },
      ],
    }),
    onDidChange: () => ({ dispose() {} }),
  },
} as unknown as IServiceAccessor;

const stubPlatform = {
  prepareVoiceCapture: startVoiceAudioLevelMonitor,
  onAppSettingsChanged: () => () => {},
} as unknown as IPlatformService;

createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={stubServices}>
    <PlatformProvider platform={stubPlatform}>
      <TabStoreProvider>
        <LCodeIntlProvider>
          <TooltipProvider>
            {params.get("mode") === "host" ? (
              <VoiceHostProvider>
                <VoiceFixtureApp />
              </VoiceHostProvider>
            ) : (
              <VoiceInputAdapterProvider adapter={useMock ? mockAdapter : null}>
                <VoiceFixtureApp />
              </VoiceInputAdapterProvider>
            )}
          </TooltipProvider>
        </LCodeIntlProvider>
      </TabStoreProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
