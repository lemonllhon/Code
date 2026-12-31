import assert from "node:assert/strict";
import test from "node:test";
import type { IModelSelectionService, ISettingService } from "@lcode/services";
import type { AppSettings } from "@lcode/shared";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import { createDesktopAssistantDictationRelay } from "./desktopAssistantDictationRelay.js";
import {
  readAssistantModelCatalogSummary,
  selectAssistantModelOnHost,
} from "./desktopAssistantModelCatalog.js";
import { dispatchAssistantModeSubmission } from "./desktopAssistantModeSubmission.js";
import { createDesktopAssistantMessageRouter } from "./desktopAssistantMessageRouter.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

function makeModelView() {
  return {
    revision: 1,
    preferredSelection: { providerId: "openai", modelId: "gpt-5" },
    providers: [
      {
        providerId: "openai",
        providerName: "OpenAI",
        config: { api: { type: "openai-responses" }, access: { type: "api-key" } },
        models: [
          {
            modelId: "gpt-5",
            config: { optionSpecs: { reasoningLevel: { values: ["medium"] } } },
            catalog: { name: "GPT-5" },
          },
          {
            modelId: "gpt-5-mini",
            config: { optionSpecs: { reasoningLevel: { values: ["medium"] } } },
            catalog: { name: "GPT-5 Mini" },
          },
        ],
      },
      {
        providerId: "anthropic",
        providerName: "Anthropic",
        config: { api: { type: "anthropic-messages" }, access: { type: "api-key" } },
        models: [
          {
            modelId: "claude-sonnet-4",
            config: { optionSpecs: { reasoningLevel: { values: ["medium", "high"] } } },
            catalog: { name: "Claude Sonnet 4" },
          },
        ],
      },
    ],
  } as unknown as Awaited<ReturnType<IModelSelectionService["getView"]>>;
}

test("readAssistantModelCatalogSummary & selectAssistantModelOnHost persist and validate selections", async () => {
  let settings: AppSettings = {} as AppSettings;
  const settingService: Pick<ISettingService, "get" | "update"> = {
    get: async () => settings,
    update: async (patch) => {
      settings = { ...settings, ...patch };
    },
  };
  const modelSelectionService: Pick<IModelSelectionService, "getView"> = {
    getView: async () => makeModelView(),
  };

  const initial = await readAssistantModelCatalogSummary(modelSelectionService, undefined);
  assert.equal(initial.defaultModelDisplayName, "GPT-5");
  assert.equal(initial.modelDisplayName, undefined);
  assert.equal(initial.modelOptions.length, 3);

  const rejected = await selectAssistantModelOnHost({
    settingService,
    modelSelectionService,
    selection: { providerId: "anthropic", modelId: "missing-model" },
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reasonCode, "model_not_found");

  const picked = await selectAssistantModelOnHost({
    settingService,
    modelSelectionService,
    selection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
  });
  assert.equal(picked.status, "accepted");
  assert.equal(settings.desktopAssistant?.modelSelection?.providerId, "anthropic");
  assert.equal(settings.desktopAssistant?.modelSelection?.modelId, "claude-sonnet-4");

  const afterPick = await readAssistantModelCatalogSummary(
    modelSelectionService,
    settings.desktopAssistant?.modelSelection ?? undefined,
  );
  assert.equal(afterPick.modelDisplayName, "Claude Sonnet 4");
  assert.deepEqual(afterPick.selectedModel, {
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
  });

  const cleared = await selectAssistantModelOnHost({
    settingService,
    modelSelectionService,
    selection: null,
  });
  assert.equal(cleared.status, "accepted");
  assert.equal(settings.desktopAssistant?.modelSelection, null);
});

test("dispatchAssistantModeSubmission creates and sends standalone turns in full-access yolo mode with modelSelection", async () => {
  const sentEnvelopes: Array<Record<string, unknown>> = [];
  const res = await dispatchAssistantModeSubmission({
    agentService: {
      sendConversationCommandV4: async ({ envelope }: { envelope: Record<string, unknown> }) => {
        sentEnvelopes.push(envelope);
        if (envelope.type === "createSession") {
          return {
            status: "accepted",
            commandId: "cmd-create",
            result: { type: "createSession", sessionId: "sess-standalone-1" },
          };
        }
        return { status: "accepted", commandId: "cmd-send" };
      },
    } as never,
    cuaPermissionService: {} as never,
    targetStore: createDesktopAssistantTargetPreviewStore(),
    workspacePath: "/home/user/.lcode/desktop-assistant",
    sessionId: "draft-local-session",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-1",
    text: "帮我总结一下今天的日程",
    mode: "ask",
    modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4" },
  });

  assert.equal(res.status, "accepted");
  assert.equal(sentEnvelopes.length, 2);
  const createPayload = sentEnvelopes[0]?.payload as {
    config?: { mode?: string; modelSelection?: { providerId: string; modelId: string } };
  };
  assert.equal(createPayload.config?.mode, "yolo");
  assert.deepEqual(createPayload.config?.modelSelection, {
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
  });
  const sendPayload = sentEnvelopes[1]?.payload as {
    mode?: string;
    modelSelection?: { providerId: string; modelId: string };
  };
  assert.equal(sendPayload.mode, "yolo");
  assert.deepEqual(sendPayload.modelSelection, {
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
  });
});

test("router handles assistant.selectModel idempotently and returns selectModel controlAck", async () => {
  const sent: HostToAssistantMessage[] = [];
  const selectedCalls: Array<{ providerId: string; modelId: string } | null> = [];
  const hostPort = {
    submitText: async () => ({ status: "accepted" as const }),
    stopExecution: async () => ({ status: "accepted" as const }),
    takeOverComputerUse: async () => ({ status: "accepted" as const }),
    navigate: async () => ({ accepted: true }),
    selectModel: async ({ selection }: { selection: { providerId: string; modelId: string } | null }) => {
      selectedCalls.push(selection);
      return { status: "accepted" as const };
    },
    startDictation: async () => {},
    pushAudio: async () => {},
    finishDictation: async () => {},
    cancelDictation: async () => {},
  };
  const binding = {
    bindingId: "bind-m",
    bindingGeneration: 1,
    ownerWindowId: 1,
    ownerHostId: "host-1",
    workspacePath: "/home/user/.lcode/desktop-assistant",
    workspaceKey: "/home/user/.lcode/desktop-assistant",
    sessionId: "draft-local-session",
    workspaceDisplayName: "LCode Dive",
    sessionDisplayName: "独立会话",
    modeCapabilities: { ask: true, look: true, act: true },
    hostAlive: true,
    progressSeq: 0,
    seenRequests: new Map<string, HostToAssistantMessage>(),
  };
  const dictation = createDesktopAssistantDictationRelay({
    assistantHolderId: "holder-1",
    captureLease: createLocalAudioCaptureLease(),
    port: hostPort,
    send: (msg) => sent.push(msg),
    sendError: () => {},
    isBindingCurrent: () => true,
  });
  const dispatch = createDesktopAssistantMessageRouter({
    hostPort,
    dictation,
    getBinding: () => binding,
    getExpectedNonce: () => "n",
    isHandshakeComplete: () => true,
    markHandshakeComplete: () => {},
    matchesActiveBinding: (id, gen) => id === "bind-m" && gen === 1,
    send: (msg) => sent.push(msg),
    sendError: () => {},
  });

  const frame = {
    type: "assistant.selectModel" as const,
    requestId: "req-sel-1",
    bindingId: "bind-m",
    bindingGeneration: 1,
    selection: { providerId: "openai", modelId: "gpt-5" },
  };
  dispatch(frame);
  await new Promise((r) => setTimeout(r, 10));
  dispatch(frame);
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(selectedCalls.length, 1);
  assert.deepEqual(selectedCalls[0], { providerId: "openai", modelId: "gpt-5" });
  assert.equal(sent.length, 2);
  assert.equal(sent[0]?.type, "host.controlAck");
  if (sent[0]?.type === "host.controlAck") {
    assert.equal(sent[0].controlKind, "selectModel");
    assert.equal(sent[0].status, "accepted");
  }
});
