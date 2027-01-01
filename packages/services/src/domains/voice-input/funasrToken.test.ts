import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { VoiceChannelConfig, VoiceDictationEvent } from "./contract.js";
import { openFunAsr } from "./funasr.js";
import { createProbeAudio } from "./sample.js";
import { createVoiceInputHost } from "./service.js";

const channel: VoiceChannelConfig = {
  id: "asr",
  kind: "funasr",
  name: "ASR",
  enabled: true,
  allowAsFallback: true,
  remoteConsentAccepted: true,
  probe: { status: "untested" },
  configRevision: 1,
  funasr: { url: "wss://speech.example/recognize" },
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "voice-token-"));
  const host = createVoiceInputHost({ root });
  t.after(async () => {
    host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { service: host.attach(false), file: join(root, "config.json") };
}

function replaceSocket(t: TestContext, socket: typeof WebSocket) {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = socket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
}

test("Host authenticates both the sample and dictation, and invalidates an active token on rotation", async (t) => {
  const requests: URL[] = [];
  // 契约只在握手边界截取地址。真实 WebSocket 收发另由 funasr.test.ts 验证。
  class SampleSocket {
    static readonly OPEN = 1;
    readonly readyState = SampleSocket.OPEN;
    readonly bufferedAmount = 0;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor(input: string) {
      requests.push(new URL(input));
      queueMicrotask(() => this.onopen?.());
    }
    send(bytes: string | Uint8Array) {
      if (typeof bytes !== "string" || JSON.parse(bytes).is_speaking !== false) return;
      this.onmessage?.({ data: JSON.stringify({ mode: "2pass-online", text: "你好" }) });
      this.onmessage?.({
        data: JSON.stringify({ mode: "2pass-offline", text: "你好世界", is_final: true }),
      });
    }
    close() {}
  }
  replaceSocket(t, SampleSocket as unknown as typeof WebSocket);
  const { service } = await fixture(t);
  const events: VoiceDictationEvent[] = [];
  service.onDidDictation((event) => events.push(event));
  const token = "test+/&=%?#";
  const saved = await service.saveConfig(1, [channel], { channelId: channel.id, apiKey: token });
  assert.equal(JSON.stringify(saved).includes(token), false);
  assert((await service.probeChannel(channel.id, 1)).ok);
  await service.startDictation("first", "editor");
  await service.pushAudio("first", 0, createProbeAudio().slice(8000, 11200));
  await service.finishDictation("first");
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "interim", "final"],
  );
  await service.startDictation("second", "editor");
  const state = await service.getSnapshot();
  const rotated = await service.saveConfig(state.revision, state.channels, {
    channelId: channel.id,
    apiKey: "replacement",
  });
  const last = events.at(-1);
  assert(last?.type === "error" && last.code === "aborted");
  await assert.rejects(service.startDictation("third", "editor"));
  assert((await service.probeChannel(channel.id, rotated.channels[0]!.configRevision)).ok);
  assert.deepEqual(
    requests.map((url) => [...url.searchParams]),
    [[["token", token]], [["token", token]], [["token", token]], [["token", "replacement"]]],
  );
  for (const url of requests) assert.equal(url.origin + url.pathname, channel.funasr!.url);
});

test("an unreadable token cannot fall back to an unauthenticated connection", async (t) => {
  const { service, file } = await fixture(t);
  await service.saveConfig(1, [channel], { channelId: channel.id, apiKey: "test" });
  const state = JSON.parse(await readFile(file, "utf8"));
  state.encrypted[channel.id] = "unreadable";
  await writeFile(file, JSON.stringify(state));
  let connections = 0;
  replaceSocket(
    t,
    class {
      constructor() {
        connections++;
        throw new Error("Unexpected connection");
      }
    } as unknown as typeof WebSocket,
  );
  const probe = await service.probeChannel(channel.id, 1);
  assert.equal(probe.ok, false);
  assert.equal(probe.reason, "backend_unavailable");
  assert.equal(connections, 0);
});

test("FunASR does not expose the connection URL on synchronous handshake failures", async (t) => {
  replaceSocket(
    t,
    class {
      constructor(input: string | URL) {
        throw new Error(String(input));
      }
    } as unknown as typeof WebSocket,
  );
  await assert.rejects(
    openFunAsr("wss://speech.example/?token=test", {
      signal: new AbortController().signal,
      onInterim() {},
      onFailure() {},
    }),
    { message: "network_error" },
  );
});

test("WSS has a separate handshake budget from LAN WS and still times out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closed: string[] = [];
  class PendingSocket {
    constructor(readonly url: string) {}
    close() {
      closed.push(this.url);
    }
  }
  replaceSocket(t, PendingSocket as unknown as typeof WebSocket);
  const options = { signal: new AbortController().signal, onInterim() {}, onFailure() {} };
  const ws = "ws://127.0.0.1/";
  const wss = "wss://speech.example/";
  const local = assert.rejects(openFunAsr(ws, options), { message: "timeout" });
  const remote = assert.rejects(openFunAsr(wss, options), { message: "timeout" });
  t.mock.timers.tick(3000);
  assert.deepEqual(closed, [ws]);
  t.mock.timers.tick(5000);
  assert.deepEqual(closed, [ws, wss]);
  await Promise.all([local, remote]);
});
