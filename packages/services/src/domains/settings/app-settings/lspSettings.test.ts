import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AppSettings } from "@lcode/shared";
import { updateConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import { createLspSettings } from "./lspSettings.js";

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "lcode-lsp-settings-"));
  const previous = process.env.LCODE_DATA_BASE_DIR;
  process.env.LCODE_DATA_BASE_DIR = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previous;
    await rm(home, { recursive: true, force: true });
  });
  const path = join(home, ".lcode", "cli", "config.json");
  const workspacePath = join(home, "workspace");
  const other = join(home, "other");
  const alias = join(home, "alias");
  await mkdir(join(workspacePath, ".lcode"), { recursive: true });
  await mkdir(other);
  await symlink(workspacePath, alias, "junction");
  const root = await realpath(workspacePath);
  const settings: AppSettings = {
    locale: "en-US",
    recentProjects: [workspacePath, alias],
    localProjects: [],
  };
  const service = createLspSettings(
    async () => settings,
    async () => {
      throw new Error("offline");
    },
  );
  const target = { workspacePath, root };
  const read = async () => JSON.parse(await readFile(path, "utf8"));
  return { path, target, alias, other, service, read, settings };
}

test("LSP settings ignore project trust and preserve explicit servers and concurrent writes", async (t) => {
  const { service, path, target, alias, other, read } = await fixture(t);
  const { workspacePath, root } = target;
  const project = join(workspacePath, ".lcode", "config.json");
  const forged = JSON.stringify({ lsp: { enabled: true, trustedRoots: [root] } });
  await writeFile(project, forged);
  const initial = await service.getLspSettings({ workspacePath });
  assert.equal(initial.root, root);
  assert.equal(initial.enabled, false);
  assert.equal(initial.trusted, false);
  assert.equal(initial.servers, null, "a failed probe cannot imply availability");
  await assert.rejects(access(path));
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  assert.deepEqual((await read()).lsp, { enabled: true, trustedRoots: [] });
  const servers = [
    { id: "custom", command: process.execPath, args: ["private"], extensions: { ".ts": "ts" } },
  ];
  await writeFile(
    path,
    JSON.stringify({ keep: 42, lsp: { enabled: true, trustedRoots: [other], servers } }),
  );
  const grant = { workspacePath: alias, root, kind: "trusted" as const, value: true };
  await Promise.all([
    service.updateLspSettings(grant),
    updateConfigDocument(path, (current) => ({ ...current, untouched: "yes" })),
  ]);
  await service.updateLspSettings(grant);
  assert.deepEqual(await read(), {
    keep: 42,
    untouched: "yes",
    lsp: { enabled: true, trustedRoots: [other, root], servers },
  });
  const snapshot = await service.getLspSettings({ workspacePath: alias });
  assert.equal(snapshot.trusted, true);
  assert.equal(snapshot.source, "explicit");
  assert.doesNotMatch(JSON.stringify(snapshot), /private/);
  await service.updateLspSettings({ ...target, kind: "enabled", value: false });
  assert.deepEqual((await read()).lsp.trustedRoots, [other, root]);
  await updateConfigDocument(path, (current) => ({
    ...current,
    lsp: { enabled: false, trustedRoots: [other, root, alias], servers: [] },
  }));
  await service.updateLspSettings({ ...target, kind: "trusted", value: false });
  assert.deepEqual((await read()).lsp, { enabled: false, trustedRoots: [other], servers: [] });
  assert.equal(await readFile(project, "utf8"), forged);
});

test("LSP settings reject stale, unknown, malformed and remote targets before writing", async (t) => {
  const { service, path, target, alias, other, settings } = await fixture(t);
  const grant = { ...target, kind: "trusted" as const, value: true };
  for (const extra of [
    { remoteSessionId: "remote" },
    { workspaceIdentity: "remote" },
    { workspacePath: "." },
    { workspacePath: other, root: await realpath(other) },
    { servers: [] },
    { trustedRoots: [other] },
  ])
    await assert.rejects(service.updateLspSettings({ ...grant, ...extra }));
  await unlink(alias);
  await symlink(other, alias, "junction");
  await assert.rejects(service.updateLspSettings({ ...grant, workspacePath: alias }));
  await assert.rejects(access(path));
  await mkdir(dirname(path), { recursive: true });
  for (const text of [
    "{",
    "[]",
    '{"lsp":null}',
    '{"lsp":{"enabled":true,"trustedRoots":["relative"]}}',
  ]) {
    await writeFile(path, text);
    await assert.rejects(service.updateLspSettings(grant));
    assert.equal(await readFile(path, "utf8"), text);
  }
  await writeFile(path, "{}");
  settings.recentProjects = [];
  await assert.rejects(service.updateLspSettings(grant));
  assert.equal(await readFile(path, "utf8"), "{}");
});

test("LSP discovery only accepts a bounded result for the same profile and canonical target", async (t) => {
  const { settings, target, other, alias, service } = await fixture(t);
  await service.updateLspSettings({ ...target, kind: "enabled", value: true });
  await service.updateLspSettings({ ...target, kind: "trusted", value: true });
  const status = {
    root: target.root,
    enabled: true,
    trusted: true,
    source: "automatic",
    servers: [
      { id: "typescript", status: "available" },
      { id: "gopls", status: "missing", detail: "go" },
    ],
  };
  let result: unknown = status;
  const live = createLspSettings(
    async () => settings,
    async (root, dataBaseDir) => {
      assert.equal(root, target.root);
      assert.equal(dataBaseDir, process.env.LCODE_DATA_BASE_DIR);
      return result;
    },
  );
  const read = () => live.getLspSettings({ workspacePath: alias });
  assert.deepEqual(await read(), status);
  for (const override of [
    { root: other },
    { enabled: false },
    { trusted: false },
    { source: "explicit" },
    { command: "private" },
    { servers: [{ id: "x", status: "running" }] },
  ]) {
    result = { ...status, ...override };
    assert.equal((await read()).servers, null);
  }
});
