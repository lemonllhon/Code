import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadUserLsp } from "./public.js";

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
