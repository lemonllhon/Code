import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveProviderNetworkOptions, type HostApiNetworkOptions } from "@lcode/provider-node";
import { createProviderConfigRuntime } from "./providerConfigRuntime.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";

test("all OAuth assignments read saved proxy/profile/default edits without restarting the config owner", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oauth-proxy-hot-update-"));
  const lcodeBuiltinFilePath = join(directory, "builtin.json");
  await writeFile(
    lcodeBuiltinFilePath,
    await readFile(
      new URL("../../../../../../config/provider/lcode-builtin.json", import.meta.url),
    ),
  );
  const runtime = createProviderConfigRuntime({
    personalFilePath: join(directory, "personal.json"),
    lcodeBuiltinFilePath,
    watch: false,
    personalPollingIntervalMs: false,
  });
  t.after(async () => {
    runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  await runtime.start();
  const config = runtime.configService;
  let defaults: HostApiNetworkOptions = { httpProxy: "http://default.fixture:7890" };
  const read = async (providerId: string) => {
    const snapshot = await config.read();
    return resolveProviderNetworkOptions(
      snapshot.personalProviders.get(providerId)?.network,
      defaults,
      snapshot.proxyProfiles,
    );
  };
  const assign = async (
    providerId: string,
    network: Parameters<typeof config.setProviderNetwork>[1],
  ) => {
    const snapshot = await config.read();
    await config.setProviderNetwork(providerId, network, {
      providerId,
      personalRevision: snapshot.personalRevision,
      inheritedModelIds: [],
      accountProvider: true,
      assertCurrent: () => {},
    });
  };
  await config.importProxyProfiles("http://fixture:before@profile.fixture:7891");
  const profile = (await config.read()).proxyProfiles![0]!;
  for (const channel of PROVIDER_AUTH_CHANNELS) {
    const id = `oauth:${channel.id}`;
    assert.deepEqual(await read(id), { forceDirect: true, caCertPath: undefined });
    await assign(id, { mode: "profile", profileId: profile.id });
    assert.equal((await read(id)).httpProxy, profile.httpProxy, channel.id);
  }
  await config.saveProxyProfile({
    ...profile,
    httpProxy: "http://fixture:after@profile.fixture:7891",
  });
  for (const channel of PROVIDER_AUTH_CHANNELS) {
    const id = `oauth:${channel.id}`;
    assert.equal(
      (await read(id)).httpProxy,
      new URL("http://fixture:after@profile.fixture:7891").href,
      channel.id,
    );
    await assign(id, { mode: "default" });
    assert.deepEqual(await read(id), defaults);
  }
  defaults = {
    httpProxy: "http://default.fixture:7892",
    noProxy: "localhost",
    caCertPath: "fixture.pem",
  };
  for (const channel of PROVIDER_AUTH_CHANNELS) {
    const id = `oauth:${channel.id}`;
    assert.deepEqual(await read(id), defaults, channel.id);
    await assign(id, { mode: "direct" });
    assert.deepEqual(await read(id), { forceDirect: true, caCertPath: "fixture.pem" });
  }
});
