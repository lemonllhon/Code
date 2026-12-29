import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { appSettingsSchema } from "@lcode/shared";
import {
  VOICE_INPUT_STORAGE_KEY,
  createDefaultLocalModels,
  doesChannelEditInvalidateProbe,
  formatVoiceElapsed,
  resolveVoicePrioritySummary,
  sanitizePersistedVoiceConfig,
  validateFunAsrUrl,
  validateHttpBaseUrl,
} from "./voiceInputDefaults.js";
import { useVoiceInputStore } from "./voiceInputStore.js";
import { voiceInputEnUS, voiceInputZhCN } from "../../../shared/i18n/locales/voiceInput.js";

describe("voice-input defaults & validation", () => {
  it("validates FunASR WebSocket URLs and rejects embedded credentials", () => {
    assert.equal(validateFunAsrUrl(""), "required");
    assert.equal(validateFunAsrUrl("not-a-url"), "invalidUrl");
    assert.equal(validateFunAsrUrl("http://127.0.0.1:10096"), "invalidProtocol");
    assert.equal(validateFunAsrUrl("ws://user:pass@127.0.0.1:10096"), "credentials");
    assert.equal(validateFunAsrUrl("ws://127.0.0.1:10096"), null);
    assert.equal(validateFunAsrUrl("wss://voice.internal.example/asr"), null);
    assert.equal(validateFunAsrUrl("ws://voice.internal.example/asr"), "restricted");
    assert.equal(validateFunAsrUrl("wss://voice.internal.example/asr?token=value"), "restricted");
  });

  it("validates standalone AI provider HTTP base URLs", () => {
    assert.equal(validateHttpBaseUrl(""), "required");
    assert.equal(validateHttpBaseUrl("ftp://api.example.com"), "invalidUrl");
    assert.equal(validateHttpBaseUrl("https://key:sec@api.example.com/v1"), "credentials");
    assert.equal(validateHttpBaseUrl("https://api.openai.com/v1"), null);
    assert.equal(validateHttpBaseUrl("http://api.example.com/v1"), "restricted");
    assert.equal(validateHttpBaseUrl("http://localhost:8080/v1"), null);
  });

  it("formats elapsed recording timer as MM:SS", () => {
    assert.equal(formatVoiceElapsed(0), "00:00");
    assert.equal(formatVoiceElapsed(6), "00:06");
    assert.equal(formatVoiceElapsed(65), "01:05");
    assert.equal(formatVoiceElapsed(120), "02:00");
  });

  it("keeps zh-CN and en-US voice-input locale keys in strict parity", () => {
    const zhKeys = Object.keys(voiceInputZhCN).sort();
    const enKeys = Object.keys(voiceInputEnUS).sort();
    assert.deepEqual(zhKeys, enKeys);
  });
});

describe("voice-input store & priority semantics", () => {
  const storageMap = new Map<string, string>();

  beforeEach(() => {
    storageMap.clear();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storageMap.set(key, value);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
      },
    });
    useVoiceInputStore.getState().resetStoreForTests();
  });

  it("starts with voice input master switch off by default", () => {
    assert.equal(appSettingsSchema.parse({}).voiceInputEnabled, false);
  });

  it("starts with no enabled remote endpoint", () => {
    const state = useVoiceInputStore.getState();
    assert.equal(state.channels.length, 0);
    const summary = resolveVoicePrioritySummary(state.channels, state.localModels);
    assert.equal(summary.effectivePrimary, null);
  });

  it("preserves probe status on rename and reorder, invalidates on endpoint change", () => {
    const store = useVoiceInputStore.getState();
    const a = store.upsertChannel({
      name: "Office FunASR",
      kind: "funasr",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      funasr: { url: "ws://127.0.0.1:10096" },
    });
    const b = store.upsertChannel({
      name: "Backup FunASR",
      kind: "funasr",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      funasr: { url: "ws://127.0.0.1:10097" },
    });

    const revA = store.markChannelProbing(a.id);
    assert.equal(revA, 1);
    assert.equal(store.markChannelProbeResult(a.id, 1, { ok: true, latencyMs: 120 }), true);

    // 改名不使检测失效
    store.upsertChannel({
      id: a.id,
      name: "Office Primary",
      kind: "funasr",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      funasr: { url: "ws://127.0.0.1:10096" },
    });
    assert.equal(
      useVoiceInputStore.getState().channels.find((item) => item.id === a.id)?.probe.status,
      "passed",
    );

    // 排序不使检测失效
    store.moveChannel(0, 1);
    const afterMove = useVoiceInputStore.getState().channels;
    assert.equal(afterMove[0]?.id, b.id);
    assert.equal(afterMove[1]?.probe.status, "passed");

    // 改地址后必须递增版本并重置检测
    assert.equal(
      doesChannelEditInvalidateProbe(afterMove[1]!, {
        id: a.id,
        name: "Office Primary",
        kind: "funasr",
        enabled: true,
        allowAsFallback: true,
        remoteConsentAccepted: true,
        funasr: { url: "ws://127.0.0.1:10098" },
      }),
      true,
    );
    store.upsertChannel({
      id: a.id,
      name: "Office Primary",
      kind: "funasr",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      funasr: { url: "ws://127.0.0.1:10098" },
    });
    const updatedA = useVoiceInputStore.getState().channels.find((item) => item.id === a.id)!;
    assert.equal(updatedA.configRevision, 2);
    assert.equal(updatedA.probe.status, "untested");

    // 迟到的旧版本检测结果必须被丢弃
    assert.equal(store.markChannelProbeResult(a.id, 1, { ok: true, latencyMs: 50 }), false);
    assert.equal(
      useVoiceInputStore.getState().channels.find((item) => item.id === a.id)?.probe.status,
      "untested",
    );
  });

  it("distinguishes configured priority order from effective primary and strips secrets", () => {
    const store = useVoiceInputStore.getState();
    const local = store.upsertChannel({
      name: "Local Offline",
      kind: "local",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      local: { modelId: "x-asr-480ms-punct-int8", revision: "480ms-punct-int8" },
    });
    const ai = store.upsertChannel({
      name: "Cloud Whisper",
      kind: "aiProvider",
      enabled: true,
      allowAsFallback: true,
      remoteConsentAccepted: true,
      aiProvider: {
        mode: "standalone",
        apiBaseUrl: "https://api.openai.com/v1",
        modelId: "whisper-1",
      },
      pendingApiKey: "sk-should-never-persist",
    });

    store.markChannelProbeResult(local.id, 1, { ok: true, latencyMs: 10 });
    store.markChannelProbeResult(ai.id, 1, { ok: true, latencyMs: 400 });

    const summary = resolveVoicePrioritySummary(
      useVoiceInputStore.getState().channels,
      createDefaultLocalModels(),
    );
    // 本地模型未下载，配置顺序第一位是 local，但当前可用首选应跳过它指向 ai
    assert.equal(summary.configuredChannels[0]?.id, local.id);
    assert.equal(summary.effectivePrimary?.id, ai.id);

    const persistedRaw = storageMap.get(VOICE_INPUT_STORAGE_KEY) ?? "";
    assert.equal(persistedRaw.includes("sk-should-never-persist"), false);

    const sanitized = sanitizePersistedVoiceConfig({
      schemaVersion: 1,
      revision: 3,
      channels: [
        {
          id: "c1",
          name: "Test",
          kind: "aiProvider",
          enabled: true,
          allowAsFallback: true,
          remoteConsentAccepted: true,
          configRevision: 1,
          aiProvider: {
            mode: "standalone",
            apiBaseUrl: "https://a.test/v1",
            modelId: "m1",
            apiKey: "secret",
          },
          probe: { status: "untested" },
        },
      ],
    });
    assert.equal(JSON.stringify(sanitized).includes("secret"), false);
  });
});
