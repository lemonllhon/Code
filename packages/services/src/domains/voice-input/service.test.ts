import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVoiceInputHost } from "./service.js";
import { VoiceError, type OpenVoice } from "./ports.js";
import type { VoiceChannelConfig, VoiceDictationEvent, IVoiceInputService } from "./contract.js";
import { createProbeAudio } from "./sample.js";

const channel = (id: string): VoiceChannelConfig => ({
  id,
  name: id,
  kind: "funasr",
  remoteConsentAccepted: true,
  allowAsFallback: true,
  enabled: true,
  configRevision: 42,
  probe: { status: "passed", testedRevision: 42 },
  funasr: { url: "ws://127.0.0.1:10096/" + id },
});
const pcm = () => new Uint8Array([1, 2, 3, 4]);
const ok: OpenVoice = async () => ({
  async push() {},
  async finish() {
    return "你好，世界。";
  },
  close() {},
});
async function setup(t: TestContext, open: OpenVoice = ok) {
  const root = await mkdtemp(join(tmpdir(), "lcode-voice-"));
  const host = createVoiceInputHost({ root, open });
  const service = host.attach(false);
  t.after(async () => {
    host.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { host, service, root };
}
async function verified(s: IVoiceInputService, channels = [channel("primary")]) {
  const snap = await s.saveConfig(1, channels);
  for (const ch of snap.channels)
    assert.equal((await s.probeChannel(ch.id, ch.configRevision)).ok, true);
}

test("Host ignores renderer probe claims, detects stale writes and invalidates a changed URL", async (t) => {
  const { service, root } = await setup(t);
  const first = await service.saveConfig(1, [channel("a")]);
  assert.equal(first.channels[0]!.probe.status, "untested");
  await assert.rejects(service.saveConfig(1, []));
  await assert.rejects(service.startDictation("a", "t"));
  assert.equal((await service.probeChannel("a", 1)).ok, true);
  const probed = await service.getSnapshot();
  const renamed = await service.saveConfig(probed.revision, [{ ...channel("a"), name: "other" }]);
  assert.equal(renamed.channels[0]!.probe.status, "passed");
  const changed = await service.saveConfig(renamed.revision, [
    { ...channel("a"), funasr: { url: "ws://localhost:1234" } },
  ]);
  assert.equal(changed.channels[0]!.probe.status, "untested");
  assert.equal(changed.channels[0]!.configRevision, 2);
  assert.equal((await readFile(join(root, "config.json"), "utf8")).includes("你好"), false);
  await assert.rejects(
    service.saveConfig(changed.revision, [
      { ...channel("a"), funasr: { url: "ws://example.com" } },
    ]),
  );
});

test("partial failure replays only to authorized fallback; late packets and duplicate frames ignored", async (t) => {
  const received: string[] = [];
  let live = false;
  const { host, service } = await setup(t, async (c, opts) => {
    if (!live) return ok(c, opts);
    return {
      async push(buf) {
        received.push(c.id + buf[0]);
        if (c.id === "a" && buf[0] === 2) throw new VoiceError("network_error");
      },
      async finish() {
        return "最终";
      },
      close() {
        opts.onInterim("late");
      },
    };
  });
  await verified(service, [
    channel("a"),
    { ...channel("b"), allowAsFallback: false },
    channel("c"),
  ]);
  live = true;
  const events: VoiceDictationEvent[] = [];
  service.onDidDictation((e) => events.push(e));
  const other = host.attach(true);
  other.onDidDictation(() => assert.fail("leaked event"));
  await service.startDictation("record", "t");
  await assert.rejects(other.pushAudio("record", 0, pcm()));
  await service.pushAudio("record", 0, pcm());
  await service.pushAudio("record", 0, pcm());
  await service.pushAudio("record", 1, new Uint8Array([2, 8]));
  await service.finishDictation("record");
  assert.deepEqual(received, ["a1", "a2", "c1", "c2"]);
  assert.deepEqual(
    events.map((x) => x.type),
    ["ready", "fallback", "final"],
  );
  assert.equal(events.at(-1)?.generation, 2);
});
test("probe cannot accept empty output, disabled consent or a stale result", async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>();
  const { service } = await setup(t, async (c) => ({
    async push() {},
    async finish() {
      if (c.id === "a") {
        started.resolve();
        await gate.promise;
        return "你好世界";
      }
      return "";
    },
    close() {},
  }));
  const state = await service.saveConfig(1, [channel("a"), channel("b")]);
  const pending = service.probeChannel("a", 1);
  await started.promise;
  await service.saveConfig(state.revision, [
    { ...channel("a"), funasr: { url: "ws://localhost:9999" } },
    channel("b"),
  ]);
  gate.resolve();
  await pending.catch(() => undefined);
  assert.equal((await service.probeChannel("b", 1)).ok, false);
  assert.equal((await service.getSnapshot()).channels[0]!.probe.status, "untested");
  await assert.rejects(service.startDictation("x", "x"));
});
test("cancelling, malformed audio and consent revocation fence the attempt", async (t) => {
  const { service } = await setup(t);
  await verified(service);
  await service.startDictation("r", "t");
  await service.cancelDictation("r");
  await assert.rejects(service.pushAudio("r", 0, pcm()));
  await service.startDictation("s", "t");
  await assert.rejects(service.pushAudio("s", 2, pcm()));
  await service.cancelDictation("s");
  const current = await service.getSnapshot();
  await service.startDictation("last", "t");
  await service.saveConfig(current.revision, [
    { ...current.channels[0]!, remoteConsentAccepted: false },
  ]);
  await assert.rejects(service.pushAudio("last", 0, pcm()));
});

test("silent input is never retried, paid outcome unknown is terminal", async (t) => {
  let live = false;
  let opened = 0;
  const { service } = await setup(t, async (c, o) => {
    if (!live) return ok(c, o);
    opened++;
    return {
      async push() {},
      async finish() {
        throw new VoiceError("unknown_paid_outcome");
      },
      close() {},
    };
  });
  await verified(service, [channel("p"), channel("q")]);
  live = true;
  await service.startDictation("r", "t");
  await service.pushAudio("r", 0, new Uint8Array(3200));
  await service.finishDictation("r");
  await service.startDictation("s", "t");
  await service.pushAudio("s", 0, pcm());
  await service.finishDictation("s");
  assert.equal(opened, 2);
});

test(
  "real host round trip with configured LAN FunASR",
  { skip: !process.env.LCODE_VOICE_TEST_URL },
  async (t) => {
    const { service } = await setup(t, async (c, o) =>
      (await import("./funasr.js")).openFunAsr(c.funasr!.url, o),
    );
    await verified(service, [
      { ...channel("server"), funasr: { url: process.env.LCODE_VOICE_TEST_URL! } },
    ]);
    const events: VoiceDictationEvent[] = [];
    service.onDidDictation((e) => events.push(e));
    await service.startDictation("test", "draft");
    const data = createProbeAudio();
    for (let i = 0; i < data.length; i += 3200)
      await service.pushAudio("test", i / 3200, data.slice(i, i + 3200));
    await service.finishDictation("test");
    assert.equal(events.filter((e) => e.type === "final" && e.text.includes("你好")).length, 1);
  },
);

test("an async probe disconnect revokes the old pass instead of reporting a cancelled probe", async (t) => {
  let fail = false;
  const { service } = await setup(t, async (c, o) => {
    if (fail) o.onFailure(new VoiceError("network_error"));
    return ok(c, o);
  });
  await verified(service);
  fail = true;
  assert.equal((await service.probeChannel("primary", 1)).ok, false);
  assert.equal((await service.getSnapshot()).channels[0]!.probe.status, "failed");
  await assert.rejects(service.startDictation("r", "target"));
});

test("a second window can revoke the active connection before final and stop replay", async (t) => {
  let recording = false;
  const gate = Promise.withResolvers<string>();
  const finalizing = Promise.withResolvers<void>();
  const { service, host } = await setup(t, async (c, o) => {
    if (!recording) return ok(c, o);
    return {
      async push() {},
      finish() {
        finalizing.resolve();
        return gate.promise;
      },
      close() {},
    };
  });
  await verified(service, [channel("first"), channel("second")]);
  recording = true;
  const events: VoiceDictationEvent[] = [];
  service.onDidDictation((e) => events.push(e));
  await service.startDictation("id", "target");
  await service.pushAudio("id", 0, pcm());
  const done = service.finishDictation("id");
  await finalizing.promise;
  const other = host.attach(false);
  const s = await other.getSnapshot();
  await other.saveConfig(
    s.revision,
    s.channels.map((c) => ({ ...c, remoteConsentAccepted: false })),
  );
  gate.resolve("must be ignored");
  await done;
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "error"],
  );
});

test("while changing services queued frames are replayed exactly once and old errors are ignored", async (t) => {
  let recording = false;
  const started = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const frames: number[] = [];
  const { service } = await setup(t, async (c, o) => {
    if (!recording) return ok(c, o);
    if (c.id === "a")
      return {
        async push() {
          throw new VoiceError("network_error");
        },
        async finish() {
          return "";
        },
        close() {
          o.onFailure(new Error("late"));
        },
      };
    started.resolve();
    await gate.promise;
    return {
      async push(buf) {
        frames.push(buf[0]!);
      },
      async finish() {
        return "done";
      },
      close() {},
    };
  });
  await verified(service, [channel("a"), channel("b")]);
  recording = true;
  await service.startDictation("r", "target");
  const one = service.pushAudio("r", 0, pcm());
  await started.promise;
  const two = service.pushAudio("r", 1, new Uint8Array([2, 4]));
  gate.resolve();
  await Promise.all([one, two]);
  await service.finishDictation("r");
  assert.deepEqual(frames, [1, 2]);
});

test(
  "host can lose its remote mid-recording and recover on the real downloaded model",
  { skip: process.env.LCODE_TEST_VOICE_DOWNLOAD !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "voice-host-model-"));
    const host = createVoiceInputHost({ root });
    const s = host.attach(false);
    const { WebSocketServer } = await import("ws");
    const { once } = await import("node:events");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    t.after(async () => {
      host.dispose();
      for (const c of server.clients) c.terminate();
      server.close();
      await rm(root, { recursive: true, force: true });
    });
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    let probe = true;
    server.on("connection", (ws) =>
      ws.on("message", (raw, binary) => {
        if (!probe) {
          if (binary) ws.terminate();
          return;
        }
        if (!binary && JSON.parse(raw.toString()).is_speaking === false)
          ws.send(JSON.stringify({ mode: "2pass-offline", is_final: true, text: "你好世界" }));
      }),
    );
    const model = (await s.getSnapshot()).localModels[0]!;
    const local: VoiceChannelConfig = {
      id: "cpu",
      kind: "local",
      name: "on device",
      allowAsFallback: true,
      remoteConsentAccepted: false,
      enabled: true,
      local: { modelId: model.id, revision: model.revision },
      probe: { status: "untested" },
      configRevision: 1,
    };
    assert.equal((await s.downloadLocalModel(model.id)).ok, true);
    await verified(s, [
      { ...channel("remote"), funasr: { url: "ws://127.0.0.1:" + address.port } },
      local,
    ]);
    probe = false;
    const events: VoiceDictationEvent[] = [];
    s.onDidDictation((e) => events.push(e));
    const audio = createProbeAudio();
    await s.startDictation("record", "test");
    for (let i = 0; i < audio.length; i += 3200)
      await s.pushAudio("record", i / 3200, audio.slice(i, i + 3200));
    await s.finishDictation("record");
    assert.ok(events.some((e) => e.type === "fallback" && e.channelId === "cpu"));
    assert.equal(events.filter((e) => e.type === "final" && e.text.includes("你好")).length, 1);
    const next = await s.getSnapshot();
    assert.equal(next.channels[0]?.probe.status, "failed");
    assert.equal(next.channels[1]?.probe.status, "passed");
    await s.deleteLocalModel(model.id);
    assert.equal((await s.getSnapshot()).channels[1]!.probe.status, "untested");
  },
);

test("unrecognized audio is distinguishable from a cancelled turn", async (t) => {
  let testing = false;
  const { service } = await setup(t, async (config, options) => ({
    ...(await ok(config, options)),
    async finish() {
      return testing ? " " : "你好，世界。";
    },
  }));
  await verified(service);
  testing = true;
  const events: VoiceDictationEvent[] = [];
  service.onDidDictation((event) => events.push(event));
  for (const id of ["silence", "blank", "cancel"]) {
    await service.startDictation(id, "editor");
    await service.pushAudio(id, 0, id === "silence" ? new Uint8Array(4) : pcm());
    if (id === "cancel") await service.cancelDictation(id);
    else await service.finishDictation(id);
    const event = events.at(-1);
    assert.ok(event?.type === "error" && event.code === "aborted");
    assert.equal(event.noSpeech === true, id !== "cancel");
  }
});
