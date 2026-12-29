import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import {
  ChannelClient,
  ChannelServer,
  Emitter,
  MessagePortProtocol,
  ProxyChannel,
  type MessagePortLike,
  type IServerChannel,
} from "@lcode/rpc";
import { createVoiceInputHost } from "#src/domains/voice-input/service.js";
import { IVoiceInputService, type VoiceDictationEvent } from "#src/domains/voice-input/contract.js";
import { takeServiceResourceDisposers } from "#src/foundation/lifecycle/serviceResourceLifecycle.js";
import { ServiceCollection } from "./collection.js";
import { attachVoiceInput, registerVoiceInputOwner } from "./voiceInputAttachment.js";

test(
  "real VoiceInputHost runs a probe, PCM dictation and cancellation over MessagePort RPC",
  { timeout: 10000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-voice-attachment-"));
    const collection = new ServiceCollection();
    const audio: Uint8Array[] = [];
    let entries = 0;
    let closed = 0;
    registerVoiceInputOwner(collection, () =>
      createVoiceInputHost({
        root,
        open: async (_channel, options) => {
          const probe = ++entries === 1;
          return {
            async push(bytes) {
              if (!probe) {
                audio.push(Uint8Array.from(bytes));
                options.onInterim("测试");
              }
            },
            async finish() {
              return probe ? "你好，世界。" : "测试语音。";
            },
            close() {
              closed++;
            },
          };
        },
      }),
    );
    const ports = new MessageChannel();
    const upstream = new MessagePortProtocol(ports.port1 as unknown as MessagePortLike);
    const downstream = new MessagePortProtocol(ports.port2 as unknown as MessagePortLike);
    const client = new ChannelClient(downstream);
    const server = new ChannelServer(upstream, "host");
    const attachment = attachVoiceInput(collection, server, {
      kind: "local",
      clientMode: "desktop-continuous",
    });
    t.after(async () => {
      attachment?.dispose();
      client.dispose();
      server.dispose();
      upstream.disconnect();
      downstream.disconnect();
      for (const dispose of takeServiceResourceDisposers(collection)) dispose();
      await rm(root, { recursive: true, force: true });
    });
    assert.ok(attachment);
    const service = ProxyChannel.toService<IVoiceInputService>(
      client.getChannel(IVoiceInputService.channelName),
    );
    const events: VoiceDictationEvent[] = [];
    const subscription = service.onDidDictation((event) => events.push(event));
    const snapshot = await service.getSnapshot();
    assert.equal(snapshot.isServerLocal, false);
    await service.saveConfig(snapshot.revision, [
      {
        id: "asr",
        kind: "funasr",
        name: "FunASR",
        enabled: true,
        allowAsFallback: true,
        remoteConsentAccepted: true,
        configRevision: 1,
        probe: { status: "untested" },
        funasr: { url: "ws://127.0.0.1:10096" },
      },
    ]);
    assert.equal((await service.probeChannel("asr", 1)).ok, true);
    await service.startDictation("first", "workspace/draft");
    const frame = new Uint8Array([255, 127, 11, 13]);
    await service.pushAudio("first", 0, frame);
    await service.finishDictation("first");
    assert.deepEqual(audio, [frame]);
    assert.deepEqual(
      events.map((event) => event.type),
      ["ready", "interim", "final"],
    );
    const result = events.at(-1);
    assert.ok(result?.type === "final" && result.text === "测试语音。");
    await service.startDictation("second", "workspace/draft");
    attachment.dispose();
    assert.equal(closed, 3);
    await assert.rejects(service.pushAudio("second", 0, frame), /unavailable/);
    subscription.dispose();
  },
);

test("voice channel is opt-in at the base transport, never a shared, remote or replayable proxy", async () => {
  const services = new ServiceCollection();
  const channels: IServerChannel[] = [];
  const server = {
    registerChannel(name: string, channel: IServerChannel) {
      assert.equal(name, "voice-input");
      channels.push(channel);
    },
  };
  let hosts = 0;
  let closed = 0;
  const events: Emitter<VoiceDictationEvent>[] = [];
  const updates = new Emitter<void>();
  registerVoiceInputOwner(services, () => {
    hosts++;
    return {
      attach(isServerLocal) {
        const emitter = new Emitter<VoiceDictationEvent>();
        events.push(emitter);
        return {
          getSnapshot: async () => ({ isServerLocal }),
          onDidDictation: emitter.event,
          onDidChangeVoice: updates.event,
          dispose() {
            closed++;
            emitter.dispose();
          },
        } as unknown as IVoiceInputService & { dispose(): void };
      },
      dispose() {
        hosts--;
      },
    };
  });
  services.exposeOnChannelServer(server);
  for (const scope of [
    { kind: "remote", clientMode: "desktop-continuous" },
    { kind: "local", clientMode: "web-remote-replayable" },
    { kind: "remote", clientMode: "web-remote-replayable" },
    { kind: "web-host" },
    { kind: "web-remote" },
  ] as const)
    assert.equal(attachVoiceInput(services, server, scope), undefined);
  assert.equal(channels.length, 0);
  assert.equal(hosts, 0);

  const first = attachVoiceInput(services, server, {
    kind: "local",
    clientMode: "desktop-continuous",
  });
  const second = attachVoiceInput(services, server, { kind: "web-root" });
  assert.ok(first && second);
  assert.equal(hosts, 1);
  assert.equal(channels.length, 2);
  assert.deepEqual(await channels[0]!.call("test", "getSnapshot", []), { isServerLocal: false });
  assert.deepEqual(await channels[1]!.call("test", "getSnapshot", []), { isServerLocal: true });
  await assert.rejects(async () => channels[0]!.call("test", "dispose", []));
  const deliveries: number[] = [];
  const changes: number[] = [];
  channels.forEach((channel, i) =>
    channel.listen("test", "onDidChangeVoice")(() => changes.push(i)),
  );
  events[0]!.fire({
    type: "interim",
    attemptId: "old",
    generation: 1,
    seq: 0,
    text: "never replay",
  });
  channels.forEach((channel, i) =>
    channel.listen("test", "onDidDictation")(() => deliveries.push(i)),
  );
  events[1]!.fire({ type: "final", attemptId: "t", generation: 1, seq: 0, text: "hello" });
  assert.deepEqual(deliveries, [1]);
  first.dispose();
  first.dispose();
  updates.fire();
  assert.deepEqual(changes, [1]);
  assert.equal(closed, 1);
  await assert.rejects(async () => channels[0]!.call("test", "getSnapshot", []));
  second.dispose();
  updates.fire();
  assert.deepEqual(changes, [1]);
  assert.equal(closed, 2);
  for (const dispose of takeServiceResourceDisposers(services)) dispose();
  assert.equal(hosts, 0);
  assert.equal(attachVoiceInput(services, server, { kind: "web-root" }), undefined);
});
