import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLspManager } from "./index.js";
import { createLiveUserLsp, inspectUserLsp, loadUserLsp } from "./public.js";

test("status distinguishes explicit, disabled, conflicting and missing services without disclosing commands", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-inspect-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const env = { LCODE_DATA_BASE_DIR: root };
  const config = join(root, ".lcode", "cli");
  const status = () => inspectUserLsp(root, env);
  assert.equal((await status()).enabled, false);
  await mkdir(config, { recursive: true });
  const entry = join(root, "private.js");
  await writeFile(entry, "throw Error()");
  const server = {
    id: "test",
    command: process.execPath,
    args: [entry],
    extensions: { ".ts": "typescript" },
  };
  const save = async (override = {}) => {
    await writeFile(
      join(config, "config.json"),
      JSON.stringify({
        lsp: { enabled: true, trustedRoots: [root], servers: [server], ...override },
      }),
    );
    return (await status()).servers;
  };
  assert.deepEqual(await save(), [{ id: "test", status: "available" }]);
  assert.equal((await save({ enabled: false }))[0]?.status, "disabled");
  assert.equal((await save({ trustedRoots: [] }))[0]?.status, "untrusted");
  assert.equal((await save({ servers: [server, server] }))[0]?.status, "invalid");
  assert.equal(
    (await save({ servers: [{ ...server, args: [join(root, "absent.js")] }] }))[0]?.status,
    "missing",
  );
  assert.deepEqual(await save({ servers: [] }), []);
  const legacy = { ...server, id: "typescript" };
  assert.deepEqual(await save({ servers: [legacy], disabledServers: [legacy.id] }), [
    { id: legacy.id, status: "available" },
  ]);
  const manager = await loadUserLsp({ env });
  assert.ok(manager);
  assert.deepEqual(manager.extensionsFor(root), [".ts"]);
  await manager.close();
  const automatic = await save({ servers: undefined });
  assert.equal(automatic.length, 19);
  assert.ok(automatic.some((item) => item.id === "react"));
  assert.ok(automatic.some((item) => item.id === "yaml"));
  assert.ok(automatic.some((item) => item.id === "xml"));
  for (const id of ["jdtls", "csharp-ls", "gopls", "dart"])
    assert.equal(automatic.find((item) => item.id === id)?.status, "missing");
  await assert.rejects(inspectUserLsp(".", env));
});

test("built-in react and typescript toggle independently while sharing one tsserver slot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-react-slot-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const env = { LCODE_DATA_BASE_DIR: root };
  const configDir = join(root, ".lcode", "cli");
  await mkdir(configDir, { recursive: true });
  const saveDisabled = async (disabledServers: string[]) => {
    await writeFile(
      join(configDir, "config.json"),
      JSON.stringify({ lsp: { enabled: true, trustedRoots: [root], disabledServers } }),
    );
    return loadUserLsp({ env });
  };
  const onlyTs = await saveDisabled(["react"]);
  assert.ok(onlyTs);
  assert.ok(onlyTs.extensionsFor(root).includes(".ts"));
  assert.ok(!onlyTs.extensionsFor(root).includes(".tsx"));
  assert.ok(!onlyTs.extensionsFor(root).includes(".jsx"));
  await onlyTs.close();

  const onlyReact = await saveDisabled(["typescript"]);
  assert.ok(onlyReact);
  assert.ok(onlyReact.extensionsFor(root).includes(".tsx"));
  assert.ok(onlyReact.extensionsFor(root).includes(".jsx"));
  assert.ok(!onlyReact.extensionsFor(root).includes(".ts"));
  await onlyReact.close();

  const counterPath = join(root, "spawns.txt");
  const mockServer = join(root, "mock-tsserver.js");
  await writeFile(
    mockServer,
    `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(counterPath)}, "1");
let buf = Buffer.alloc(0);
function send(msg) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...msg });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const at = buf.indexOf("\\r\\n\\r\\n");
    if (at < 0) return;
    const len = Number(buf.subarray(0, at).toString().split(":")[1]);
    if (buf.length < at + 4 + len) return;
    const msg = JSON.parse(buf.subarray(at + 4, at + 4 + len));
    buf = buf.subarray(at + 4 + len);
    if (msg.method === "initialize") send({ id: msg.id, result: { capabilities: { textDocumentSync: 1, hoverProvider: true } } });
    else if (msg.method === "textDocument/hover") send({ id: msg.id, result: { contents: "ok" } });
    else if (msg.method === "shutdown") send({ id: msg.id, result: null });
    else if (msg.method === "exit") process.exit(0);
  }
});
`,
  );
  await writeFile(join(root, "App.tsx"), "export const App = () => <div />;");
  await writeFile(join(root, "util.ts"), "export const x = 1;");
  const active = new Set<string>();
  const shared = {
    slotId: "tsserver",
    command: process.execPath,
    args: [mockServer],
  };
  const manager = createLspManager(
    [
      { id: "typescript", ...shared, extensions: { ".ts": "typescript" } },
      { id: "react", ...shared, extensions: { ".tsx": "typescriptreact" } },
    ],
    undefined,
    () => false,
    ({ serverId }) => {
      active.add(serverId);
      return () => active.delete(serverId);
    },
  );
  await manager.query({
    workspaceRoot: root,
    filePath: join(root, "App.tsx"),
    operation: "hover",
    position: { line: 0, character: 13 },
  });
  assert.deepEqual([...active], ["react"]);
  await manager.query({
    workspaceRoot: root,
    filePath: join(root, "util.ts"),
    operation: "hover",
    position: { line: 0, character: 13 },
  });
  assert.deepEqual([...active].sort(), ["react", "typescript"]);
  assert.equal(
    (await import("node:fs/promises").then((f) => f.readFile(counterPath, "utf8"))).length,
    1,
  );
  await manager.close();
  assert.equal(active.size, 0);
});

test("shell tool status distinguishes executable presence without launching tools", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-shell-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { LCODE_DATA_BASE_DIR: root, PATH: root };
  const detail = async () =>
    (await inspectUserLsp(root, env)).servers.find((s) => s.id === "bash")?.detail;
  assert.equal(await detail(), "ShellCheck − · shfmt −");
  const suffix = process.platform === "win32" ? ".exe" : "";
  await writeFile(join(root, "shellcheck" + suffix), "", { mode: 0o755 });
  assert.equal(await detail(), "ShellCheck ✓ · shfmt −");
  await writeFile(join(root, "shfmt" + suffix), "", { mode: 0o755 });
  assert.equal(await detail(), "ShellCheck ✓ · shfmt ✓");
});

test("automatic switches are strict, profile-scoped and independent of trust and enablement", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-switches-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { LCODE_DATA_BASE_DIR: join(root, "profile") };
  const dir = join(env.LCODE_DATA_BASE_DIR, ".lcode", "cli");
  const status = () => inspectUserLsp(root, env);
  const ids = (await status()).servers.map((server) => server.id);
  const lsp = { enabled: true, trustedRoots: [root], disabledServers: ids };
  await mkdir(join(root, ".lcode", "cli"), { recursive: true });
  await writeFile(join(root, ".lcode", "cli", "config.json"), JSON.stringify({ lsp }));
  assert.equal(await loadUserLsp({ env }), undefined);
  const initial = await status();
  assert.equal(initial.enabled, false);
  assert.ok(initial.servers.every((server) => !server.switchedOff));
  await mkdir(dir, { recursive: true });
  const set = (disabledServers: unknown) =>
    writeFile(join(dir, "config.json"), JSON.stringify({ lsp: { ...lsp, disabledServers } }));
  await set(ids);
  const disabled = await status();
  assert.equal(disabled.enabled, true);
  assert.equal(disabled.trusted, true);
  assert.deepEqual(
    disabled.servers.map((server) => server.id),
    ids,
  );
  assert.ok(disabled.servers.every((server) => server.switchedOff));
  assert.equal(disabled.servers.find((server) => server.id === "jdtls")?.status, "missing");
  assert.equal(await loadUserLsp({ env }), undefined);
  for (const invalid of [["unknown"], ["vue", "vue"], [...ids, "vue"], "vue", null]) {
    await set(invalid);
    await assert.rejects(status());
    assert.equal(await loadUserLsp({ env }), undefined);
  }
});

test("LSP reads only the specified user config, requires an exact trusted root and rejects ambiguous providers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-user-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, "user.json");
  const entry = join(root, "server.js");
  const nested = join(root, "nested");
  await mkdir(nested);
  await writeFile(entry, 'throw new Error("discovery must not launch the server")');
  const server = {
    id: "ts",
    command: process.execPath,
    args: [entry],
    extensions: { ".ts": "typescript" },
  };
  const lsp = { enabled: true, trustedRoots: [root], servers: [server] };
  await writeFile(join(root, "config.json"), JSON.stringify({ lsp }));
  assert.equal(await loadUserLsp({ configPath }), undefined);
  for (const override of [
    { enabled: false },
    { trustedRoots: [] },
    { trustedRoots: [join(root, "missing-root")] },
    { trustedRoots: [entry] },
    { servers: [] },
    { servers: [{ ...server, command: "node" }] },
    { servers: [{ ...server, args: ["./missing.js"] }] },
    { servers: [server, { ...server, id: "dup" }] },
    { servers: [server, { ...server, extensions: { ".js": "javascript" } }] },
  ]) {
    await writeFile(configPath, JSON.stringify({ lsp: { ...lsp, ...override } }));
    assert.equal(await loadUserLsp({ configPath }), undefined);
  }
  await writeFile(configPath, JSON.stringify({ lsp }));
  const manager = await loadUserLsp({ configPath });
  assert.ok(manager);
  assert.deepEqual(manager.extensionsFor(root), [".ts"]);
  assert.deepEqual(manager.extensionsFor(nested), []);
  await assert.rejects(
    manager.query({
      workspaceRoot: nested,
      operation: "hover",
      filePath: entry,
      position: { line: 0, character: 0 },
    }),
    { code: "permission_denied" },
  );
  await manager.close();
});

test("explicit reload rechecks an unchanged server definition in the same live owner", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-reload-"));
  const configPath = join(root, "config.json");
  const entry = join(root, "server.js");
  const servers = [
    { id: "sample", command: process.execPath, args: [entry], extensions: { ".ts": "typescript" } },
  ];
  const lsp = { enabled: true, trustedRoots: [root], servers };
  const live = createLiveUserLsp({ configPath });
  t.after(async () => {
    await live.close();
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(entry, 'throw Error("must not start during discovery")');
  await writeFile(configPath, JSON.stringify({ lsp }));
  await live.refresh();
  assert.equal(live.availableFor(root), true);
  await rm(entry);
  await writeFile(configPath, JSON.stringify({ lsp, unrelated: 1 }));
  await live.refresh();
  assert.equal(live.availableFor(root), true);
  await writeFile(
    configPath,
    JSON.stringify({ lsp, lspReloadToken: "bddfcf1d-0334-479b-b62a-a08d4ded2329" }),
  );
  await live.refresh();
  assert.equal(live.availableFor(root), false);
  await writeFile(entry, 'throw Error("still only discovering")');
  await live.refresh();
  assert.equal(live.availableFor(root), true);
});

test("live LSP reads the user file on every admission and recovers after revocation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-refresh-"));
  const other = join(root, "other");
  await mkdir(other);
  const configPath = join(root, "user.json");
  const entry = join(root, "server.js");
  await writeFile(entry, 'throw Error("discovery cannot start a server")');
  const server = {
    id: "test",
    command: process.execPath,
    args: [entry],
    extensions: { ".ts": "typescript" },
  };
  const lsp = { enabled: true, trustedRoots: [root], servers: [server] };
  const save = (changes = {}) =>
    writeFile(configPath, JSON.stringify({ lsp: { ...lsp, ...changes } }));
  const live = createLiveUserLsp({ configPath });
  t.after(async () => {
    await live.close();
    await rm(root, { recursive: true, force: true });
  });
  await live.refresh();
  assert.deepEqual(live.extensionsFor(root), []);
  await save();
  await live.refresh();
  assert.deepEqual(live.extensionsFor(root), [".ts"]);
  assert.deepEqual(live.extensionsFor(other), []);
  const query = () =>
    live.query({
      operation: "hover",
      workspaceRoot: root,
      filePath: "test.ts",
      position: { line: 0, character: 0 },
    });
  await save({ trustedRoots: [other] });
  await assert.rejects(query(), { code: "permission_denied" });
  assert.deepEqual(live.extensionsFor(other), [".ts"]);
  await save({ servers: [{ ...server, extensions: { ".js": "javascript" } }] });
  await assert.rejects(query(), { code: "unavailable" });
  assert.deepEqual(live.extensionsFor(root), [".js"]);
  for (const revoke of [
    () => save({ enabled: false }),
    () => save({ trustedRoots: [] }),
    () => save({ trustedRoots: ["relative"] }),
    () => save({ servers: [] }),
    () => save({ servers: [server, server] }),
    () => save({ unknown: true }),
    () => writeFile(configPath, "{"),
    () => rm(configPath),
  ]) {
    await save();
    await live.refresh();
    assert.deepEqual(live.extensionsFor(root), [".ts"]);
    await revoke();
    await assert.rejects(query(), { code: "unavailable" });
    assert.equal(live.availableFor?.(root), false);
  }
});

test("discovery aligns junction aliases with canonical trustedRoots and rejects redirected untrusted targets", async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-junction-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const trustedDir = join(base, "trusted");
  const untrustedDir = join(base, "untrusted");
  const alias = join(base, "alias");
  await mkdir(trustedDir);
  await mkdir(untrustedDir);
  await symlink(trustedDir, alias, "junction");
  const configPath = join(base, "config.json");
  const entry = join(base, "server.js");
  await writeFile(entry, 'throw Error("discovery only")');
  await writeFile(
    configPath,
    JSON.stringify({
      lsp: {
        enabled: true,
        trustedRoots: [trustedDir],
        servers: [
          {
            id: "test",
            command: process.execPath,
            args: [entry],
            extensions: { ".ts": "typescript" },
          },
        ],
      },
    }),
  );
  const manager = await loadUserLsp({ configPath });
  assert.ok(manager);
  t.after(() => manager.close());
  // 经目录联接打开已授权的规范根，availableFor 与 extensionsFor 均应命中授权
  assert.equal(manager.availableFor?.(alias), true);
  assert.deepEqual(manager.extensionsFor(alias), [".ts"]);
  // 联接改向未授权目录后，实时 realpath 校验必须立刻拒绝
  await rm(alias, { recursive: true, force: true });
  await symlink(untrustedDir, alias, "junction");
  assert.equal(manager.availableFor?.(alias), false);
  await assert.rejects(
    manager.query({
      operation: "hover",
      workspaceRoot: alias,
      filePath: "a.ts",
      position: { line: 0, character: 0 },
    }),
    { code: "permission_denied" },
  );
});
