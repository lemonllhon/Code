import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createLspManager } from "./index.js";
import { isIgnoredWatchPath, isManifestPath, supportsRecursiveWatch } from "./workspace-watcher.js";

const watchedFixture = String.raw`
const fs = require('node:fs');
let pending = Buffer.alloc(0), open;
function record(value) { fs.appendFileSync('events', value + '\n'); }
function send(message) {
  const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write('Content-Length: ' + frame.length + '\r\n\r\n');
  process.stdout.write(frame);
}
function handle({ id, method, params }) {
  if (method === 'initialize') {
    record('initialize:' + Boolean(params.capabilities?.workspace?.didChangeWatchedFiles));
    send({
      id,
      result: {
        capabilities: {
          hoverProvider: true,
          textDocumentSync: 2,
        },
      },
    });
  } else if (method === 'workspace/didChangeWatchedFiles') {
    record('watched:' + JSON.stringify(params.changes));
  } else if (method === 'textDocument/didOpen') {
    open = params.textDocument;
  } else if (method === 'textDocument/didClose') {
    open = undefined;
  } else if (method === 'textDocument/hover') {
    send({ id, result: { contents: open.text } });
  } else if (method === 'shutdown') {
    send({ id, result: null });
  } else if (method === 'exit') {
    process.exit(0);
  }
}
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const sep = pending.indexOf('\r\n\r\n');
    if (sep < 0) return;
    const size = Number(pending.subarray(0, sep).toString().split(':')[1]);
    const end = sep + 4 + size;
    if (pending.length < end) return;
    handle(JSON.parse(pending.subarray(sep + 4, end)));
    pending = pending.subarray(end);
  }
});
`;

test("workspace watcher helpers classify platforms, manifests, and ignored directories", () => {
  assert.equal(supportsRecursiveWatch("win32"), true);
  assert.equal(supportsRecursiveWatch("darwin"), true);
  assert.equal(supportsRecursiveWatch("linux"), false);

  for (const manifest of [
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "pyproject.toml",
    "go.mod",
    "Cargo.toml",
    "pom.xml",
    "build.gradle.kts",
    "App.csproj",
    "Solution.slnx",
    "pubspec.yaml",
    "composer.lock",
  ]) {
    assert.equal(isManifestPath(manifest), true, manifest);
  }
  for (const nonManifest of ["src/app.ts", "main.py", "Reader.java", "README.md"]) {
    assert.equal(isManifestPath(nonManifest), false, nonManifest);
  }

  for (const ignored of [
    ".git/HEAD",
    "node_modules/pkg/index.ts",
    "target/debug/main.rs",
    "obj/Debug/App.cs",
    "__pycache__/mod.py",
  ]) {
    assert.equal(isIgnoredWatchPath(ignored), true, ignored);
  }
  assert.equal(isIgnoredWatchPath("src/app.ts"), false);
});

test("notifyFilesChanged hot-syncs ordinary edits/deletes without restart and invalidates on manifest edits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-hotsync-"));
  const entry = join(root, "fixture.cjs");
  const appFile = join(root, "app.py");
  const depFile = join(root, "dep.py");
  const readme = join(root, "README.md");
  await Promise.all([
    writeFile(entry, watchedFixture),
    writeFile(appFile, "v1"),
    writeFile(depFile, "dep1"),
    writeFile(readme, "docs"),
  ]);
  const manager = createLspManager([
    {
      id: "py",
      command: process.execPath,
      args: [entry],
      extensions: { ".py": "python" },
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const queryApp = () =>
    manager.query({
      workspaceRoot: root,
      filePath: appFile,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  assert.equal((await queryApp()).hover?.text, "v1");

  // Unrelated file change must neither restart nor emit watched notification
  await writeFile(readme, "updated docs");
  manager.notifyFilesChanged?.([readme]);
  assert.equal((await queryApp()).hover?.text, "v1");

  // Ordinary source edit + deletion hot-sync via workspace/didChangeWatchedFiles without restart
  await writeFile(appFile, "v2");
  await unlink(depFile);
  manager.notifyFilesChanged?.([appFile, depFile]);
  assert.equal((await queryApp()).hover?.text, "v2");

  const midEvents = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(midEvents.filter((e) => e.startsWith("initialize:")).length, 1);
  assert.equal(midEvents[0], "initialize:true");
  const watchedLines = midEvents
    .filter((e) => e.startsWith("watched:"))
    .map((e) => JSON.parse(e.slice("watched:".length)) as Array<{ uri: string; type: number }>);
  assert.ok(watchedLines.length >= 1);
  const allChanges = watchedLines.flat();
  assert.ok(
    allChanges.some((c) => c.uri === pathToFileURL(appFile).href && c.type === 2),
    "modified source must emit FileChangeType.Changed (2)",
  );
  assert.ok(
    allChanges.some((c) => c.uri === pathToFileURL(depFile).href && c.type === 3),
    "deleted source must emit FileChangeType.Deleted (3)",
  );

  // Manifest edit must invalidate and force a fresh initialize on the next query
  const manifest = join(root, "pyproject.toml");
  await writeFile(manifest, "[project]\nname='demo'\n");
  manager.notifyFilesChanged?.([manifest]);
  assert.equal((await queryApp()).hover?.text, "v2");

  await manager.close();
  const finalEvents = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(finalEvents.filter((e) => e.startsWith("initialize:")).length, 2);
});

test("watchMode invalidate reuses across read-only queries and restarts after a source change", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-watch-inv-"));
  const entry = join(root, "fixture.cjs");
  const file = join(root, "main.dart");
  await Promise.all([writeFile(entry, watchedFixture), writeFile(file, "int a = 1;")]);
  const manager = createLspManager([
    {
      id: "dart",
      command: process.execPath,
      args: [entry],
      extensions: { ".dart": "dart" },
      reuse: true,
      watchMode: supportsRecursiveWatch() ? "invalidate" : undefined,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const query = () =>
    manager.query({
      workspaceRoot: root,
      filePath: file,
      operation: "hover",
      position: { line: 0, character: 0 },
    });

  assert.equal((await query()).hover?.text, "int a = 1;");
  assert.equal((await query()).hover?.text, "int a = 1;");
  let lines = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(lines.filter((e) => e.startsWith("initialize:")).length, 1);

  await writeFile(file, "int a = 2;");
  if (supportsRecursiveWatch()) {
    // Allow OS watcher delivery for external mutation simulation
    await delay(50);
  } else {
    manager.notifyFilesChanged?.([file]);
  }
  assert.equal((await query()).hover?.text, "int a = 2;");
  await manager.close();
  lines = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(lines.filter((e) => e.startsWith("initialize:")).length, 2);
});
