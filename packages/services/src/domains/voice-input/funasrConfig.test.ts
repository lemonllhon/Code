import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createVoiceConfig } from "./config.js";
import type { VoiceChannelConfig } from "./contract.js";

const url = "wss://speech.invalid/recognize";
const credential = { channelId: "asr", apiKey: "fixture+/&=%?#" };
const channel: VoiceChannelConfig = {
  id: credential.channelId,
  name: "ASR",
  kind: "funasr",
  enabled: true,
  allowAsFallback: true,
  remoteConsentAccepted: true,
  configRevision: 99,
  probe: { status: "passed", testedRevision: 99 },
  funasr: { url, credentialConfigured: true, credentialVersion: 99 },
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-funasr-"));
  const opened = new Set<ReturnType<typeof createVoiceConfig>>();
  function open() {
    const config = createVoiceConfig(root, () => {});
    opened.add(config);
    return config;
  }
  const config = open();
  t.after(async () => {
    for (const item of opened) item.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { config, open, file: join(root, "config.json") };
}

test("FunASR retains same-address secrets on reopen and edits, invalidates tests on rotation or removal", async (t) => {
  const { config, open, file } = await fixture(t);
  await config.save(1, [channel], credential);
  assert.ok(!(await readFile(file, "utf8")).includes(credential.apiKey));
  config.dispose();
  const reopened = open();
  const saved = await reopened.read();
  assert.equal(await reopened.decrypt(saved, channel.id), credential.apiKey);
  const first = saved.channels[0]!;
  assert.deepEqual(first.funasr, { url, credentialConfigured: true, credentialVersion: 1 });
  assert.equal(first.configRevision, 1);
  const probe = { status: "passed", testedRevision: 1, testedAt: "2026-01-01" } as const;
  const tested = await reopened.record(first, probe);
  assert.ok(tested);
  await reopened.save(tested.revision, [
    {
      ...channel,
      name: "Renamed",
      enabled: false,
      funasr: { url: "wss://Speech.invalid:443/recognize" },
    },
  ]);
  const renamed = await reopened.read();
  assert.deepEqual(renamed.encrypted, saved.encrypted);
  assert.deepEqual(renamed.channels[0]!.probe, probe);
  assert.deepEqual(renamed.channels[0]!.funasr, first.funasr);
  const cleared = { ...channel, funasr: { url, credentialConfigured: false } };
  await reopened.save(renamed.revision, [cleared], { ...credential, apiKey: "replacement" });
  const rotated = await reopened.read();
  assert.equal(await reopened.decrypt(rotated, channel.id), "replacement");
  assert.deepEqual(rotated.channels[0]!.funasr, {
    url,
    credentialConfigured: true,
    credentialVersion: 2,
  });
  assert.equal(rotated.channels[0]!.configRevision, 2);
  assert.equal(rotated.channels[0]!.probe.status, "untested");
  assert.equal(await reopened.record(renamed.channels[0]!, probe), undefined);
  await assert.rejects(reopened.save(renamed.revision, [cleared]), /changed/);
  await reopened.save(rotated.revision, [cleared]);
  const removed = await reopened.read();
  assert.deepEqual(removed.encrypted, {});
  assert.equal(removed.channels[0]!.configRevision, 3);
  assert.deepEqual(removed.channels[0]!.funasr, {
    url,
    credentialConfigured: false,
    credentialVersion: 3,
  });
  assert.equal(await reopened.record(rotated.channels[0]!, probe), undefined);
});

test("legacy FunASR settings keep their passed probe and accept normalized international paths", async (t) => {
  const { config, file } = await fixture(t);
  const path = url + "/" + "语".repeat(260);
  const legacy = { ...channel, funasr: { url: new URL(path).href + "?" } };
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      revision: 2,
      channels: [legacy],
      encrypted: {},
      bindings: {},
    }),
  );
  await config.save(2, [{ ...legacy, funasr: { url: path } }]);
  const updated = (await config.read()).channels[0]!;
  assert.equal(updated.configRevision, legacy.configRevision);
  assert.deepEqual(updated.probe, legacy.probe);
  assert.equal(updated.funasr?.credentialConfigured, false);
});

test("FunASR never accepts claimed credentials or transfers ciphertext to another address, channel or provider", async (t) => {
  const { config } = await fixture(t);
  await config.save(1, [channel]);
  const initial = await config.read();
  assert.equal(initial.channels[0]!.funasr?.credentialConfigured, false);
  assert.equal(initial.channels[0]!.funasr?.credentialVersion, 0);
  const provider: VoiceChannelConfig = {
    ...channel,
    kind: "aiProvider",
    aiProvider: { mode: "standalone", apiBaseUrl: "https://speech.invalid/", modelId: "fixture" },
  };
  for (const replacement of [
    [{ ...channel, funasr: { url: url + "/other" } }],
    [{ ...channel, funasr: { url: "ws://127.0.0.1/" } }],
    [{ ...channel, id: "different" }],
    [provider],
    [],
  ]) {
    await config.save((await config.read()).revision, [channel], credential);
    const saved = await config.read();
    assert.ok(saved.encrypted[channel.id]);
    await config.save(saved.revision, replacement);
    assert.deepEqual((await config.read()).encrypted, {});
  }
});

test("FunASR rejects embedded credentials, invalid targets and plaintext WS tokens without persisting or echoing them", async (t) => {
  const { config, file } = await fixture(t);
  const plain = { ...channel, funasr: { url: "ws://127.0.0.1/" } };
  await config.save(1, [plain]);
  const state = await config.read();
  const raw = await readFile(file, "utf8");
  await assert.rejects(
    config.save(state.revision, [plain], credential),
    /Invalid credential target/,
  );
  await assert.rejects(config.save(state.revision, [], credential), /Invalid credential target/);
  for (const invalid of [
    url + "?token=fixture",
    url + "#fixture",
    "wss://fixture@speech.invalid/",
    "wss://@speech.invalid/",
    url + "#",
    url + "?",
  ]) {
    const draft = { ...channel, funasr: { url: invalid } };
    await assert.rejects(config.save(state.revision, [draft]), {
      message: "Voice service requires a secure or trusted LAN URL",
    });
  }
  assert.equal(await readFile(file, "utf8"), raw);
  state.channels[0]!.funasr!.url = url + "?token=fixture";
  await writeFile(file, JSON.stringify(state));
  await assert.rejects(config.read(), { message: "Cannot read voice settings" });
});
