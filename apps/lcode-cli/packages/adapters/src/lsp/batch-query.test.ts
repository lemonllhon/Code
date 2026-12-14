import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LspLifecycleEvent, LspQueryExecutionMeta } from "@lcode/contracts";
import { resolveCursorPosition } from "./documents.js";
import { createLspManager } from "./index.js";
import { createLiveLsp } from "./live.js";

const batchFixture = String.raw`
const fs = require('node:fs');
let pending = Buffer.alloc(0), open;
function record(value) { fs.appendFileSync('events', value + '\n'); }
function send(message) {
  const frame = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write('Content-Length: ' + frame.length + '\r\n\r\n');
  process.stdout.write(frame);
}
function handle({ id, method, params }) {
  record(method);
  if (method === 'initialize') {
    send({
      id,
      result: {
        capabilities: {
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          textDocumentSync: 2,
        },
      },
    });
  } else if (method === 'textDocument/didOpen') {
    if (open) throw Error('interleaving');
    open = params.textDocument;
    record('open-version:' + params.textDocument.version);
  } else if (method === 'textDocument/didClose') {
    open = undefined;
  } else if (method === 'textDocument/hover') {
    if (open.text.includes('STDERR_CRASH')) {
      process.stderr.write('simulated fatal stderr\n');
      process.exit(2);
    }
    send({ id, result: { contents: 'const alpha: number' } });
  } else if (method === 'textDocument/references') {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } };
    send({ id, result: [{ uri: open.uri, range }] });
  } else if (method === 'textDocument/definition') {
    const range = { start: params.position, end: params.position };
    send({ id, result: [{ targetUri: open.uri, targetSelectionRange: range }] });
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

test("LspManager.queryBatch shares one didOpen/didClose, isolates item errors, and emits meta + lifecycle events", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-batch-"));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "sample.ts");
  await Promise.all([
    writeFile(entry, batchFixture),
    writeFile(filePath, "export const alpha = 1;\nexport const beta = alpha;\n"),
  ]);
  const lifecycle: LspLifecycleEvent[] = [];
  const manager = createLspManager(
    [
      {
        id: "fake-ts",
        command: process.execPath,
        args: [entry],
        extensions: { ".ts": "typescript" },
      },
    ],
    undefined,
    undefined,
    undefined,
    undefined,
    (event) => lifecycle.push(event),
  );
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const metas: LspQueryExecutionMeta[] = [];
  const outcomes1 = await manager.queryBatch!(
    {
      workspaceRoot: root,
      filePath,
      includeSourceHash: true,
      items: [
        { operation: "hover", position: { line: 0, character: 13 }, symbolName: "alpha" },
        { operation: "findReferences", position: { line: 0, character: 13 }, symbolName: "alpha" },
        { operation: "incomingCalls", position: { line: 0, character: 13 } },
        { operation: "goToDefinition", position: { line: 99, character: 0 } },
        { operation: "goToDefinition", position: { line: 1, character: 20 }, symbolName: "alpha" },
      ],
    },
    { onMeta: (meta) => metas.push(meta) },
  );

  assert.equal(outcomes1.length, 5);
  assert.equal(outcomes1[0]!.ok, true);
  assert.equal(outcomes1[1]!.ok, true);
  assert.deepEqual(outcomes1[2], { ok: false, code: "unsupported_operation" });
  assert.deepEqual(outcomes1[3], { ok: false, code: "invalid_position" });
  assert.equal(outcomes1[4]!.ok, true);
  if (outcomes1[0]!.ok && outcomes1[1]!.ok && outcomes1[4]!.ok) {
    assert.ok(outcomes1[0]!.result.sourceHash);
    assert.equal(outcomes1[0]!.result.sourceHash, outcomes1[1]!.result.sourceHash);
    assert.equal(outcomes1[0]!.result.sourceHash, outcomes1[4]!.result.sourceHash);
  }
  assert.deepEqual(metas, [{ serverId: "fake-ts", reused: false, batchMode: "shared-open" }]);

  // Second batch on warm connection reuses server and increments version only once
  await manager.queryBatch!(
    {
      workspaceRoot: root,
      filePath,
      includeSourceHash: true,
      items: [
        { operation: "hover", position: { line: 0, character: 13 } },
        { operation: "findReferences", position: { line: 0, character: 13 } },
      ],
    },
    { onMeta: (meta) => metas.push(meta) },
  );
  assert.deepEqual(metas[1], { serverId: "fake-ts", reused: true, batchMode: "shared-open" });

  await manager.close();
  const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(events.filter((e) => e === "initialize").length, 1);
  assert.equal(events.filter((e) => e === "textDocument/didOpen").length, 2);
  assert.equal(events.filter((e) => e === "textDocument/didClose").length, 2);
  assert.deepEqual(
    events.filter((e) => e.startsWith("open-version:")),
    ["open-version:1", "open-version:2"],
  );
  assert.equal(lifecycle.filter((e) => e.type === "started").length, 1);
  assert.equal(lifecycle.filter((e) => e.type === "evicted").length, 1);
  const evicted = lifecycle.find((e) => e.type === "evicted");
  assert.equal(evicted?.type === "evicted" ? evicted.reason : undefined, "closed");
});

test("queryBatch spawns reuse:false server only once for all items and emits stderr lifecycle event on crash", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-batch-oneshot-"));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "one.ts");
  await Promise.all([
    writeFile(entry, batchFixture),
    writeFile(filePath, "export const alpha = 1;\n"),
  ]);
  const lifecycle: LspLifecycleEvent[] = [];
  const manager = createLspManager(
    [
      {
        id: "oneshot",
        command: process.execPath,
        args: [entry],
        extensions: { ".ts": "typescript" },
        reuse: false,
      },
    ],
    undefined,
    undefined,
    undefined,
    undefined,
    (event) => lifecycle.push(event),
  );
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const live = createLiveLsp(async () => ({
    revision: "rev1",
    load: async () => ({ ...manager, extensionsFor: () => [".ts"] }),
  }));
  const res = await live.queryBatch!({
    workspaceRoot: root,
    filePath,
    includeSourceHash: true,
    items: [
      { operation: "hover", position: { line: 0, character: 13 } },
      { operation: "findReferences", position: { line: 0, character: 13 } },
      { operation: "goToDefinition", position: { line: 0, character: 13 } },
    ],
  });
  assert.equal(
    res.every((o) => o.ok),
    true,
  );

  const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
  assert.equal(
    events.filter((e) => e === "initialize").length,
    1,
    "reuse:false batch must spawn once",
  );
  assert.equal(events.filter((e) => e === "textDocument/didOpen").length, 1);
  assert.equal(events.filter((e) => e === "textDocument/didClose").length, 1);

  // Trigger stderr crash and confirm lifecycle stderr event fires
  await writeFile(filePath, "STDERR_CRASH\n");
  await assert.rejects(() =>
    manager.query({
      workspaceRoot: root,
      filePath,
      operation: "hover",
      position: { line: 0, character: 0 },
    }),
  );
  const stderrEvent = lifecycle.find((e) => e.type === "stderr");
  assert.ok(stderrEvent && stderrEvent.type === "stderr");
  assert.equal(stderrEvent.serverId, "oneshot");
  assert.match(stderrEvent.stderr, /simulated fatal stderr/);
});

test("queryBatch rejects stale generation invalidated during reuse:false disconnect or queue wait", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-batch-gen-")));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "sample.ts");
  await writeFile(entry, batchFixture);
  await writeFile(filePath, "export const alpha = 1;\n");

  let onDisconnect = () => {};
  let metaCalls = 0;
  const manager = createLspManager(
    [
      {
        id: "oneshot",
        command: process.execPath,
        args: [entry],
        extensions: { ".ts": "typescript" },
        reuse: false,
      },
    ],
    undefined,
    undefined,
    () => () => onDisconnect(),
  );
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  // Invalidate + mutate file inside the reuse:false disconnect callback: batch MUST reject with source_changed
  onDisconnect = () => {
    manager.invalidate(root);
  };
  await assert.rejects(
    () =>
      manager.queryBatch!(
        {
          workspaceRoot: root,
          filePath,
          includeSourceHash: true,
          items: [
            { operation: "hover", position: { line: 0, character: 13 } },
            { operation: "findReferences", position: { line: 0, character: 13 } },
          ],
        },
        {
          onMeta: () => {
            metaCalls++;
          },
        },
      ),
    { code: "source_changed" },
  );
  assert.equal(metaCalls, 0, "stale rejected batch must not emit completion metadata");

  // Clean subsequent batch without invalidation succeeds
  onDisconnect = () => {};
  const okRes = await manager.queryBatch!({
    workspaceRoot: root,
    filePath,
    includeSourceHash: true,
    items: [
      { operation: "hover", position: { line: 0, character: 13 } },
      { operation: "goToDefinition", position: { line: 0, character: 13 } },
    ],
  });
  assert.equal(
    okRes.every((o) => o.ok),
    true,
  );
});

test("resolveCursorPosition enforces exact Unicode identifier boundaries and rejects substring or ambiguous snaps", () => {
  const line = 'const 中文值 = 1; const 值 = "right"; const αβ = 1; const β = 2;';
  const zh = resolveCursorPosition(line, { line: 0, character: 0 }, "值");
  assert.equal(zh.character, line.indexOf('值 = "right"'));
  const greek = resolveCursorPosition(line, { line: 0, character: 0 }, "β");
  assert.equal(greek.character, line.indexOf("β = 2"));

  // Never fall back to substring matches like "id" inside "void" or "width"
  assert.throws(
    () => resolveCursorPosition("void render(int width) {}", { line: 0, character: 0 }, "id"),
    { code: "invalid_position" },
  );

  // Ambiguous exact matches on one line require a disambiguating character position
  const ambiguous = "  return merge(a.id, b.id);";
  assert.throws(() => resolveCursorPosition(ambiguous, { line: 0, character: 0 }, "id"), {
    code: "invalid_position",
  });
  assert.equal(
    resolveCursorPosition(ambiguous, { line: 0, character: 22 }, "id").character,
    ambiguous.lastIndexOf("id"),
  );
  assert.equal(
    resolveCursorPosition("id = wrap(id);", { line: 0, character: 0 }, "id").character,
    0,
  );
});

test("configless TS inferred project handles goToImplementation, workspaceSymbol, and order-independent queryBatch", async (t) => {
  const require = createRequire(new URL("../../../cli/package.json", import.meta.url));
  const tsServer = {
    id: "typescript",
    command: process.execPath,
    args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
    tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
    extensions: { ".ts": "typescript" },
  };
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-inferred-batch-")));
  const ifacePath = join(root, "iface.ts");
  await writeFile(ifacePath, "export interface Writer { save(): void; }\n");
  await writeFile(
    join(root, "impl.ts"),
    'import { Writer } from "./iface";\nexport class TextWriter implements Writer { save() {} }\nexport function SiblingOnlyTest() {}\n',
  );
  const manager = createLspManager([tsServer]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const implItem = {
    operation: "goToImplementation" as const,
    position: { line: 0, character: 0 },
    symbolName: "save",
  };
  const wsItem = {
    operation: "workspaceSymbol" as const,
    position: { line: 0, character: 0 },
    query: "SiblingOnlyTest",
  };
  const impactItem = {
    operation: "impact" as const,
    position: { line: 0, character: 0 },
    symbolName: "save",
  };

  const singleImpl = await manager.query({ workspaceRoot: root, filePath: ifacePath, ...implItem });
  assert.equal(singleImpl.status, "ok");
  assert.equal(singleImpl.locations?.[0]?.file_path, "impl.ts");

  const singleWs = await manager.query({ workspaceRoot: root, filePath: ifacePath, ...wsItem });
  assert.equal(singleWs.status, "ok");
  assert.equal(singleWs.locations?.[0]?.name, "SiblingOnlyTest");

  const orderA = await manager.queryBatch!({
    workspaceRoot: root,
    filePath: ifacePath,
    items: [implItem, wsItem, impactItem],
  });
  const orderB = await manager.queryBatch!({
    workspaceRoot: root,
    filePath: ifacePath,
    items: [impactItem, implItem, wsItem],
  });
  assert.deepEqual(
    orderA.map((o) => (o.ok ? [o.result.operation, o.result.status] : [o.code])),
    [
      ["goToImplementation", "ok"],
      ["workspaceSymbol", "ok"],
      ["impact", "ok"],
    ],
  );
  assert.deepEqual(
    orderB.map((o) => (o.ok ? [o.result.operation, o.result.status] : [o.code])),
    [
      ["impact", "ok"],
      ["goToImplementation", "ok"],
      ["workspaceSymbol", "ok"],
    ],
  );
});
