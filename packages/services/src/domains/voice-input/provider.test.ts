import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { parseProviderConfig, type Provider } from "@lcode/provider";
import { createHostApiNetworkTransport } from "@lcode/provider-node";
import { createVoiceInputHost } from "./service.js";
import { createProbeAudio } from "./sample.js";
import type { VoiceChannelConfig, VoiceDictationEvent } from "./contract.js";
import { batchRecognizer, voiceProviders } from "./provider.js";
import { createVoiceConfig } from "./config.js";

test("standalone transcriptions: credential stays private, file is WAV and endpoint change drops old key", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "voice-provider-"));
  const key = randomUUID();
  let calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.url, "/v1/audio/transcriptions");
    assert.equal(req.headers.authorization, "Bearer " + key);
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const body = Buffer.concat(chunks);
    assert.ok(body.includes("RIFF") && body.includes("WAVE") && body.includes("voice-test"));
    assert.ok(!body.includes(key));
    calls++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ text: "你好世界" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const host = createVoiceInputHost({ root });
  t.after(async () => {
    host.dispose();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const service = host.attach(false);
  const c: VoiceChannelConfig = {
    id: "p",
    name: "provider",
    kind: "aiProvider",
    enabled: true,
    allowAsFallback: true,
    remoteConsentAccepted: true,
    configRevision: 1,
    probe: { status: "untested" },
    aiProvider: {
      mode: "standalone",
      modelId: "voice-test",
      apiBaseUrl: "http://127.0.0.1:" + addr.port + "/v1",
    },
  };
  const first = await service.saveConfig(1, [c], { channelId: "p", apiKey: key });
  assert.equal(first.channels[0]?.aiProvider?.credentialConfigured, true);
  assert.ok(!JSON.stringify(first).includes(key));
  assert.ok(!(await readFile(join(root, "config.json"), "utf8")).includes(key));
  assert.equal((await service.probeChannel("p", 1)).ok, false);
  assert.equal(calls, 0);
  assert.equal((await service.probeChannel("p", 1, true)).ok, true);
  const events: VoiceDictationEvent[] = [];
  service.onDidDictation((e) => events.push(e));
  await service.startDictation("r", "t");
  await service.pushAudio("r", 0, createProbeAudio().slice(8000, 11200));
  assert.equal(calls, 1);
  await service.finishDictation("r");
  assert.equal(calls, 2);
  assert.equal(events.at(-1)?.type, "final");
  const state = await service.getSnapshot();
  // 绕开 UI 及文件监听直接模拟另一窗口提交停用，上传前仍须同步核对。
  const privateState = createVoiceConfig(root, () => {});
  t.after(() => privateState.dispose());
  const provider = voiceProviders(privateState, {});
  const active = state.channels[0]!;
  const stamp = await provider.binding(active, await privateState.read());
  assert.ok(stamp);
  const pending = await provider.open(active, new AbortController().signal, stamp);
  await pending.push(createProbeAudio());
  const revoked = await service.saveConfig(state.revision, [
    { ...active, remoteConsentAccepted: false },
  ]);
  await assert.rejects(pending.finish(), { code: "aborted" });
  pending.close();
  assert.equal(calls, 2);
  const next = await service.saveConfig(revoked.revision, [
    { ...c, aiProvider: { ...c.aiProvider!, apiBaseUrl: "https://example.org/v1" } },
  ]);
  assert.equal(next.channels[0]?.aiProvider?.credentialConfigured, false);
  assert.equal(next.channels[0]?.probe.status, "untested");
});

test("AI rejects unsupported or ambiguous responses without replaying a possibly billed call", async () => {
  for (const [status, expected] of [
    [401, "backend_unavailable"],
    [429, "rate_limited"],
    [502, "unknown_paid_outcome"],
    [200, "unknown_paid_outcome"],
  ] as const) {
    const recognizer = batchRecognizer(
      "test",
      async () => new Response("not a transcript", { status }),
      new AbortController().signal,
    );
    await recognizer.push(new Uint8Array(128));
    await assert.rejects(recognizer.finish(), { code: expected });
    recognizer.close();
  }
});

test("managed provider uses enabled registry key and transport, rotation invalidates old detection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "voice-managed-"));
  let key = randomUUID(),
    calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.url, "/v1/audio/transcriptions");
    assert.equal(req.headers.authorization, "Bearer " + key);
    assert.match(req.headers["content-type"] ?? "", /^multipart\/form-data;/);
    for await (const _ of req) {
      /* consume request */
    }
    calls++;
    res.end(JSON.stringify({ text: "你好世界" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const transport = createHostApiNetworkTransport(async () => ({ forceDirect: true }));
  const host = createVoiceInputHost({
    root,
    providerRuntime: {
      start: async () => {},
      registryService: {
        onDidChange: () => () => {},
        getProvider: (providerId) => ({
          providerId,
          models: [],
          config: parseProviderConfig({
            group: "standard-personal",
            access: {
              type: "api-key",
              apiKeys: [
                { id: "old", apiKey: randomUUID(), enabled: false },
                { id: "good", apiKey: key, enabled: true },
              ],
            },
            api: { type: "openai-chat-completions", baseUrl: "http://127.0.0.1:" + addr.port },
            network: { mode: "direct" },
          }) as Provider["config"],
        }),
      },
      fetchRelayedModel: (network, url, init) => {
        assert.equal(network.forceDirect, true);
        return transport.fetch(url, init);
      },
    },
  });
  t.after(async () => {
    host.dispose();
    await transport.disposeAndWait();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const service = host.attach(false);
  const c: VoiceChannelConfig = {
    id: "provider",
    name: "provider",
    kind: "aiProvider",
    enabled: true,
    allowAsFallback: true,
    remoteConsentAccepted: true,
    configRevision: 1,
    probe: { status: "untested" },
    aiProvider: { mode: "existing", providerId: "fake", modelId: "voice-test" },
  };
  await service.saveConfig(1, [c]);
  const probe = await service.probeChannel(c.id, 1, true);
  assert.equal(probe.ok, true, probe.reason);
  assert.equal(calls, 1);
  const checked = await service.getSnapshot();
  assert.equal(checked.channels[0]!.probe.status, "passed");
  assert.ok(!JSON.stringify(checked).includes(key));
  key = randomUUID();
  const changed = await service.getSnapshot();
  assert.equal(changed.channels[0]!.probe.status, "untested");
  assert.equal(changed.channels[0]!.enabled, false);
  await assert.rejects(service.startDictation("record", "draft"));
  assert.equal(calls, 1);
});
