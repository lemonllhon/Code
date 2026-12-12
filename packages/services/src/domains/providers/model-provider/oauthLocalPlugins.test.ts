import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { ProviderAccounts } from "./providerAccounts.js";
import { stageOAuthPlugin } from "./oauthPluginPackage.js";

const manifest = {
  schemaVersion: 1,
  id: "fixture",
  name: "External Fixture",
  version: "1.0.0",
  entry: "index.mjs",
  files: ["index.mjs", "lib/name.mjs"],
};
const plugin = `import { name } from './lib/name.mjs';
export function createDriver({fetch,oauth}) {
  if (typeof fetch !== 'function' || !oauth.codex) throw Error();
  return {
    routingSingleAttempt:true, methods: async () => [{id:'login',label:name,type:'oauth'}],
    authorize: async () => ({method:'code', complete:async () => ({type:'oauth',identityKey:'fixture'})}),
    models: async () => [{id:'demo',name,protocol:'openai-responses',baseURL:'https://fixture.invalid/v1'}],
    quota:async () => ({windows:[{name:'Daily',amount:2,limit:10}]}),
    fetch:async (req,ctx) => new Response((await ctx.read()).identityKey + ':' + (await req.json()).model)
  }
}`;
const channelId = "plugin-fixture";
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "local OAuth #"));
  const source = join(dir, "source"),
    root = join(dir, "oauth-plugins");
  const saved = new Map([["api", "untouched"]]);
  const hosts: ProviderAccounts[] = [];
  t.after(async () => {
    for (const host of hosts) await host.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(source, "lib"), { recursive: true });
  const writeManifest = (data: unknown) =>
    writeFile(join(source, "lcode-oauth.json"), JSON.stringify(data));
  await writeManifest(manifest);
  await writeFile(join(source, "index.mjs"), plugin);
  const renameModel = (name: string) =>
    writeFile(join(source, "lib/name.mjs"), `export const name=${JSON.stringify(name)}`);
  await renameModel("Demo");
  const stage = () =>
    stageOAuthPlugin(source, root, async () => true).then((ticket) => {
      assert.ok(ticket);
      return ticket;
    });
  const host = (channels: readonly { id: string; name: string }[] = []) => {
    const service = new ProviderAccounts({
      lockPath: join(dir, "accounts"),
      oauthPluginRoot: root,
      channels,
      credentials: {
        load: async (key) => saved.get(key) ?? null,
        save: async (k, v) => {
          saved.set(k, v);
        },
        delete: async (k) => {
          saved.delete(k);
        },
      },
    });
    hosts.push(service);
    return service;
  };
  return { stage, host, source, root, saved, writeManifest, renameModel };
}

test("trusted snapshot is independent, reloads, uses real account transport, uninstalls and reinstalls fresh", async (t) => {
  const { host, stage, source, saved, renameModel } = await setup(t);
  const first = host();
  const ticket = await stage();
  await renameModel("Updated");
  const view = await first.importOAuthPlugin(ticket);
  assert.equal(view.canManageOAuthPlugins, true);
  assert.equal(view.channels[0]?.pluginVersion, "1.0.0");
  assert.equal(view.channels[0]?.methods[0]?.label, "Demo");
  assert.equal(JSON.stringify(view).includes(source), false);
  await assert.rejects(first.importOAuthPlugin(ticket));
  await assert.rejects(first.importOAuthPlugin(await stage()), /OAUTH_PLUGIN_DUPLICATE/);
  const attempt = await first.startAuthorization({ channelId, methodId: "login" });
  const connection = await first.completeAuthorization(attempt.attemptId, "ok");
  assert.ok(connection.connectionId);
  assert.equal((await first.getQuota(connection.connectionId)).windows[0]?.used, 2);
  const cold = host();
  assert.equal((await cold.readAccountsSnapshot()).accounts[0]?.models[0]?.name, "Demo");
  assert.equal(cold.channelName(channelId), manifest.name);
  const auth = await cold.resolveRequestAuth(channelId, "demo", "openai-responses", "session", {
    capability: "single-attempt-routing-v1",
    workspaceKey: "fixture",
    sessionId: "session",
    attemptId: randomUUID(),
    turnId: randomUUID(),
    tokens: { total: 128, quality: "bound" },
  });
  const response = await fetch(auth.baseURL + "/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "demo", input: "test" }),
  });
  assert.equal(await response.text(), "fixture:demo");
  const pending = await first.startAuthorization({ channelId, methodId: "login" });
  const removed = await cold.removeOAuthPlugin(channelId);
  assert.equal(removed.accounts.length, 0);
  assert.equal(removed.channels.length, 0);
  assert.equal(await readFile(join(source, "index.mjs"), "utf8"), plugin);
  assert.equal(saved.get("api"), "untouched");
  assert.equal(
    (await cold.importOAuthPlugin(await stage())).channels[0]?.methods[0]?.label,
    "Updated",
  );
  assert.notEqual(
    (await first.completeAuthorization(pending.attemptId, "late")).status,
    "completed",
  );
  assert.equal((await first.getView()).accounts.length, 0);
  await assert.rejects(first.removeOAuthPlugin("codex"));
});

test("native confirmation cancellation, invalid packages, symlinks and non-tickets never register a channel", async (t) => {
  const { host, source, root, stage, writeManifest } = await setup(t);
  const service = host();
  assert.equal(await stageOAuthPlugin(source, root, async () => false), null);
  await assert.rejects(service.importOAuthPlugin(source));
  for (const files of [
    ["../index.mjs"],
    ["index.mjs", "../bad.mjs"],
    ["index.mjs", "INDEX.mjs"],
    ["index.mjs", "lib\\name.mjs"],
  ]) {
    await writeManifest({ ...manifest, files });
    await assert.rejects(stage);
  }
  await writeManifest(manifest);
  await writeFile(join(source, "index.mjs"), "export const invalid = true;");
  await assert.rejects(service.importOAuthPlugin(await stage()), /OAUTH_PLUGIN_INVALID/);
  await symlink(join(source, "lib"), join(source, "link"), "junction");
  await writeManifest({ ...manifest, files: ["index.mjs", "link/name.mjs"] });
  await assert.rejects(stage);
  assert.deepEqual((await service.getView()).channels, []);
});

test(
  "other windows receive plugin changes without polling and unprivileged Hosts reject management",
  { timeout: 10000 },
  async (t) => {
    const { host, stage, root } = await setup(t);
    const writer = host(),
      reader = host();
    await reader.getView();
    const change = (installed: boolean) =>
      new Promise<void>((resolve) => {
        const subscription = reader.onDidChange((view) => {
          if (view.channels.some((c) => c.id === channelId) === installed) {
            subscription.dispose();
            resolve();
          }
        });
        t.after(() => subscription.dispose());
      });
    const added = change(true);
    await writer.importOAuthPlugin(await stage());
    await added;
    const removed = change(false);
    await writer.removeOAuthPlugin(channelId);
    await removed;
    const limited = new ProviderAccounts({
      lockPath: join(root, "limited"),
      channels: [],
      credentials: { load: async () => null, save: async () => {}, delete: async () => {} },
    });
    t.after(() => limited.dispose());
    assert.equal((await limited.getView()).canManageOAuthPlugins, undefined);
    await assert.rejects(limited.importOAuthPlugin(await stage()), /OAUTH_PLUGIN_UNAVAILABLE/u);
    await assert.rejects(limited.removeOAuthPlugin(channelId), /OAUTH_PLUGIN_UNAVAILABLE/u);
  },
);

test("built-in Lemon Codex needs no import and takes precedence without deleting an earlier install", async (t) => {
  const { host, stage, writeManifest, root } = await setup(t);
  const id = "plugin-lemon-codex";
  const builtin = PROVIDER_AUTH_CHANNELS.filter((channel) => channel.id === id);
  assert.deepEqual(builtin, [{ id, name: "Lemon Codex" }]);
  const checkBuiltin = async (service: ProviderAccounts) => {
    const { channels } = await service.getView();
    assert.equal(channels.length, 1);
    assert.equal(channels[0]?.name, "Lemon Codex");
    assert.equal(channels[0]?.pluginVersion, undefined);
    assert.deepEqual(
      channels[0]?.methods.map((method) => method.id),
      ["browser", "device"],
    );
  };
  const fresh = host(builtin);
  await checkBuiltin(fresh);
  await fresh.dispose();
  await writeManifest({ ...manifest, id: "lemon-codex" });
  const old = host();
  await old.importOAuthPlugin(await stage());
  const attempt = await old.startAuthorization({ channelId: id, methodId: "login" });
  const account = await old.completeAuthorization(attempt.attemptId, "fixture");
  assert.ok(account.connectionId);
  await old.dispose();
  const before = await readFile(join(root, "installed.json"), "utf8");
  const upgraded = host(builtin);
  await checkBuiltin(upgraded);
  await assert.rejects(upgraded.importOAuthPlugin(await stage()), /OAUTH_PLUGIN_DUPLICATE/);
  await assert.rejects(upgraded.removeOAuthPlugin(id), /OAUTH_PLUGIN_UNAVAILABLE/);
  assert.equal((await upgraded.getView()).accounts[0]?.connectionId, account.connectionId);
  assert.equal(await readFile(join(root, "installed.json"), "utf8"), before);
  const restored = host();
  assert.equal((await restored.getView()).channels[0]?.methods[0]?.label, "Demo");
});
