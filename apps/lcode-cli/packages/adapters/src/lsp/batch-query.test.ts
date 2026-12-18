import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LspLifecycleEvent, LspQueryExecutionMeta } from "@lcode/contracts";
import { resolveCursorPosition } from "./documents.js";
import { createLspManager } from "./index.js";
import { createLiveLsp } from "./live.js";
import { ServerSlot } from "./server-slot.js";
import { SlotInvalidationState } from "./slot-failure.js";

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
    send({ id, result: { contents: 'version ' + open.version + ' line ' + params.position.line } });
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

test("live final authorization still fences an already released one-shot slot", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-live-release-")));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "sample.ts");
  let released = false;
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
    () => () => {
      released = true;
    },
  );
  let change: () => Promise<void>;
  const live = createLiveLsp(async () => {
    if (released) {
      released = false;
      await change();
    }
    return {
      revision: "initial",
      load: async () => ({ ...manager, extensionsFor: () => [".ts"] }),
    };
  });
  t.after(async () => {
    await live.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await writeFile(entry, batchFixture);
  await writeFile(filePath, "const a = 1;");
  const item = { operation: "hover" as const, position: { line: 0, character: 6 } };
  const target = { workspaceRoot: root, filePath };
  const options = { onMeta: () => metaCalls++ };
  change = async () => {
    live.notifyFilesChanged?.([join(root, "dependency.ts")]);
  };
  await assert.rejects(live.query({ ...target, ...item }, options), { code: "source_changed" });
  change = () => writeFile(filePath, "const a = 2;");
  await assert.rejects(live.queryBatch!({ ...target, items: [item] }, options), {
    code: "source_changed",
  });
  assert.equal(metaCalls, 0);
  change = async () => {};
  assert.equal((await live.query({ ...target, ...item }, options)).status, "ok");
  assert.equal(metaCalls, 1);
});

test("reuse:false disconnect rejects explicit invalidation and external target edits", async (t) => {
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

  // Explicit invalidation must reject even without a disk edit.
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

  // External disk edit during reuse:false disconnect WITHOUT calling invalidate() must be rejected for BOTH single and batch
  onDisconnect = () => {
    writeFileSync(filePath, "export const beta: string = 'new';\n");
  };
  let singleMeta = 0;
  await assert.rejects(
    () =>
      manager.query(
        {
          workspaceRoot: root,
          filePath,
          operation: "hover",
          position: { line: 0, character: 13 },
        },
        {
          onMeta: () => {
            singleMeta++;
          },
        },
      ),
    { code: "source_changed" },
  );
  assert.equal(singleMeta, 0, "stale single query edited during exit must not emit metadata");

  await writeFile(filePath, "export const alpha = 1;\n");
  let batchMeta = 0;
  await assert.rejects(
    () =>
      manager.queryBatch!(
        {
          workspaceRoot: root,
          filePath,
          includeSourceHash: true,
          items: [
            { operation: "hover", position: { line: 0, character: 13 } },
            { operation: "goToDefinition", position: { line: 0, character: 13 } },
          ],
        },
        {
          onMeta: () => {
            batchMeta++;
          },
        },
      ),
    { code: "source_changed" },
  );
  assert.equal(batchMeta, 0, "stale batch edited during exit must not emit metadata");
  onDisconnect = () => {};
});

for (const scenario of [
  "single",
  "batch",
  "explicit",
  "rewrite",
  "abort",
  "twice",
  "writer",
] as const) {
  test(`reuse:false shell invalidation in connection release: ${scenario}`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-release-")));
    const entry = join(root, "fixture.cjs");
    const filePath = join(root, "sample.ts");
    const controller = new AbortController();
    const metas: LspQueryExecutionMeta[] = [];
    let releases = 0;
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
      // 连接注销发生在语义结果全部返回后的 close 中；不能用首项请求的门闩代替这个窗口。
      () => () => {
        releases++;
        if (releases !== 1 && scenario !== "twice") return;
        manager.invalidate(root, "shell");
        if (scenario === "explicit") manager.invalidate(root, "explicit");
        if (scenario === "rewrite") writeFileSync(filePath, "export const other = 2;\n");
        if (scenario === "abort") controller.abort();
      },
      undefined,
      undefined,
      { hasActiveWrites: () => scenario === "writer" && releases > 0 },
    );
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });
    await Promise.all([
      writeFile(entry, batchFixture),
      writeFile(filePath, "export const alpha = 1;\nexport const beta = alpha;\n"),
    ]);

    const options = {
      signal: controller.signal,
      onMeta: (meta: LspQueryExecutionMeta) => metas.push(meta),
    };
    const target = { workspaceRoot: root, filePath };
    const hover = { operation: "hover", position: { line: 0, character: 13 } } as const;
    const success = scenario === "single" || scenario === "batch";
    if (scenario === "single") {
      const result = await manager.query({ ...target, ...hover }, options);
      assert.equal(result.hover?.text, "version 2 line 0");
    } else {
      const batch = manager.queryBatch!(
        {
          ...target,
          items: [hover, { operation: "hover", position: { line: 1, character: 13 } }],
        },
        options,
      );
      if (scenario === "batch") {
        const outcomes = await batch;
        assert.deepEqual(
          outcomes.map((item) => item.ok && item.result.hover?.text),
          ["version 2 line 0", "version 2 line 1"],
        );
      } else {
        await assert.rejects(
          batch,
          scenario === "abort" ? { name: "AbortError" } : { code: "source_changed" },
        );
      }
    }
    assert.deepEqual(
      metas,
      success
        ? [
            {
              serverId: "oneshot",
              reused: false,
              batchMode: scenario === "single" ? "single" : "shared-open",
            },
          ]
        : [],
    );
    const attempts = success || scenario === "twice" ? 2 : 1;
    assert.equal(releases, attempts);
    const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    for (const method of [
      "initialize",
      "textDocument/didOpen",
      "textDocument/didClose",
      "shutdown",
    ]) {
      assert.equal(events.filter((e) => e === method).length, attempts, method);
    }
    assert.equal(
      events.filter((e) => e === "textDocument/hover").length,
      attempts * (scenario === "single" ? 1 : 2),
    );
  });
}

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
    resolveCursorPosition("id = wrap(id);", { line: 0, character: 0 }, "id", true).character,
    0,
  );
  // Duplicate symbol starting at column 0 MUST reject when character was omitted (explicitCharacter: false)
  assert.throws(
    () => resolveCursorPosition("nameX.nameX;", { line: 0, character: 0 }, "nameX", false),
    { code: "invalid_position" },
  );
  assert.equal(
    resolveCursorPosition("nameX.nameX;", { line: 0, character: 0 }, "nameX", true).character,
    0,
  );
  assert.equal(
    resolveCursorPosition("nameX.nameX;", { line: 0, character: 6 }, "nameX", true).character,
    6,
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

test("configless TS mixed queryBatch keeps diagnostics, hover, and goToDefinition consistent with standalone queries", async (t) => {
  const require = createRequire(new URL("../../../cli/package.json", import.meta.url));
  const tsServer = {
    id: "typescript",
    command: process.execPath,
    args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
    tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
    extensions: { ".ts": "typescript" },
  };
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-ts-mix-")));
  const mainPath = join(root, "main.ts");
  await writeFile(mainPath, "const a = missingFn();\nconsole.log(a);\n");
  await writeFile(join(root, "lib.ts"), "function missingFn() {\n  return 1;\n}\n");
  const manager = createLspManager([tsServer]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  const diagItem = { operation: "diagnostics" as const, position: { line: 0, character: 0 } };
  const hoverItem = {
    operation: "hover" as const,
    position: { line: 0, character: 0 },
    symbolName: "a",
  };
  const defItem = {
    operation: "goToDefinition" as const,
    position: { line: 0, character: 0 },
    symbolName: "missingFn",
  };
  const wsItem = {
    operation: "workspaceSymbol" as const,
    position: { line: 0, character: 0 },
    query: "missingFn",
  };

  const standaloneDiag = await manager.query({
    workspaceRoot: root,
    filePath: mainPath,
    ...diagItem,
  });
  assert.equal(standaloneDiag.status, "ok");
  assert.ok(standaloneDiag.diagnostics?.some((d) => d.code === "2304"));

  const diagThenWs = await manager.queryBatch!({
    workspaceRoot: root,
    filePath: mainPath,
    items: [diagItem, wsItem],
  });
  const wsThenDiag = await manager.queryBatch!({
    workspaceRoot: root,
    filePath: mainPath,
    items: [wsItem, diagItem, hoverItem, defItem],
  });

  assert.ok(diagThenWs[0]?.ok && diagThenWs[0].result.diagnostics?.some((d) => d.code === "2304"));
  assert.ok(
    diagThenWs[1]?.ok &&
      diagThenWs[1].result.locations?.some(
        (l) => l.file_path === "lib.ts" && l.name === "missingFn",
      ),
  );
  assert.ok(
    wsThenDiag[0]?.ok &&
      wsThenDiag[0].result.locations?.some(
        (l) => l.file_path === "lib.ts" && l.name === "missingFn",
      ),
  );
  assert.ok(wsThenDiag[1]?.ok && wsThenDiag[1].result.diagnostics?.some((d) => d.code === "2304"));
  assert.ok(wsThenDiag[2]?.ok && /\bany\b/.test(wsThenDiag[2].result.hover?.text ?? ""));
  assert.ok(wsThenDiag[3]?.ok && wsThenDiag[3].result.status === "empty");
});

const gatedFixture = String.raw`
const fs = require('node:fs');
const path = require('node:path');
let pending = Buffer.alloc(0), open, gateConsumed = false;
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
          textDocumentSync: 2,
        },
      },
    });
  } else if (method === 'textDocument/didOpen') {
    open = params.textDocument;
  } else if (method === 'textDocument/didClose') {
    open = undefined;
  } else if (method === 'textDocument/definition') {
    const reply = () => {
      const range = { start: params.position, end: params.position };
      send({ id, result: [{ targetUri: open.uri, targetSelectionRange: range }] });
    };
    const gateFile = path.join(process.cwd(), 'gate');
    if (!gateConsumed && fs.existsSync(gateFile)) {
      gateConsumed = true;
      fs.writeFileSync(path.join(process.cwd(), 'entered'), '1');
      const timer = setInterval(() => {
        if (fs.existsSync(path.join(process.cwd(), 'release'))) {
          clearInterval(timer);
          reply();
        }
      }, 10);
    } else {
      reply();
    }
  } else if (method === 'textDocument/references') {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } };
    send({ id, result: [{ uri: open.uri, range }] });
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

async function waitForFile(filePath: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await readFile(filePath);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

for (const scenario of ["unchanged", "rewrite", "explicit"] as const) {
  test(`queued query after invalidation: ${scenario}`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-queued-")));
    const entry = join(root, "fixture.cjs");
    const filePath = join(root, "sample.ts");
    const source = "export const alpha = 1;\n";
    const slot = new ServerSlot(
      {
        id: "fake-ts",
        command: process.execPath,
        args: [entry],
        extensions: { ".ts": "typescript" },
      },
      root,
      root,
      undefined,
      () => {},
      () => false,
    );
    t.after(async () => {
      await slot.close();
      await rm(root, { recursive: true, force: true });
    });
    await Promise.all([
      writeFile(entry, gatedFixture),
      writeFile(filePath, source),
      writeFile(join(root, "gate"), "1"),
    ]);
    const target = { workspaceRoot: root, filePath, position: { line: 0, character: 13 } };
    const first = slot.query({ ...target, operation: "goToDefinition" });
    await waitForFile(join(root, "entered"));
    const second = slot.query({ ...target, operation: "findReferences" });
    // 不靠固定延时猜测磁盘速度；首项仍由夹具阻塞，排队项必须已经取得失效前的正文。
    const captured = await slot["queue"][0]?.queuedSource;
    assert.equal(captured?.ok ? captured.source.text : undefined, source);
    const settled = Promise.allSettled([first, second]);
    await rm(join(root, "gate"));
    if (scenario === "rewrite") await writeFile(filePath, "export const alpha = 2;\n");
    slot.invalidate(scenario === "explicit" ? "explicit" : "shell");
    await writeFile(join(root, "release"), "1");
    for (const outcome of await settled) {
      if (scenario === "unchanged") {
        assert.equal(outcome.status, "fulfilled");
        assert.equal(outcome.value.status, "ok");
      } else {
        assert.equal(outcome.status, "rejected");
        assert.equal(outcome.reason.code, "source_changed");
      }
    }
    const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    assert.equal(events.filter((e) => e === "initialize").length, scenario === "unchanged" ? 2 : 1);
  });
}

test("soft-invalidation retry rejects on serverRoot drift", async (t) => {
  // 1. Shell 新建嵌套 go.work 改变了工程根时，软重试必须拒绝 source_changed 而非在旧 serverRoot 上盲目重试。
  {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-shell-rootdrift-")));
    const subDir = join(root, "sub");
    const entry = join(root, "fixture.cjs");
    const filePath = join(subDir, "main.go");
    await mkdir(subDir, { recursive: true });
    await Promise.all([
      writeFile(entry, gatedFixture),
      writeFile(join(root, "go.mod"), "module example.test/root\n"),
      writeFile(filePath, "package main\nfunc alpha() {}\n"),
      writeFile(join(root, "gate"), "1"),
    ]);
    const manager = createLspManager([
      {
        id: "fake-go",
        command: process.execPath,
        args: [entry],
        extensions: { ".go": "go" },
        projectRootMode: "go",
        reuse: true,
      },
    ]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });

    const q = manager.query({
      workspaceRoot: root,
      filePath,
      operation: "goToDefinition",
      position: { line: 1, character: 5 },
    });
    await waitForFile(join(root, "entered"));
    await rm(join(root, "gate"), { force: true });
    // Shell 未改 main.go，但新建了 sub/go.work 改变了应命中的 serverRoot
    await writeFile(join(subDir, "go.work"), "go 1.22\nuse .\n");
    manager.invalidate(root, "shell");
    await writeFile(join(root, "release"), "1");
    await assert.rejects(q, { code: "source_changed" });
    const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    assert.equal(
      events.filter((e) => e === "initialize").length,
      1,
      "serverRoot drift must abort before spawning a cold server at the stale root",
    );
  }
});

for (const partial of [false, true]) {
  test(`shell invalidation while a batch item is in flight: partial=${partial}`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-shell-batch-once-")));
    const entry = join(root, "fixture.cjs");
    const filePath = join(root, "sample.ts");
    await Promise.all([
      writeFile(entry, gatedFixture),
      writeFile(filePath, "export const alpha = 1;\n"),
      writeFile(join(root, "gate"), "1"),
    ]);
    const manager = createLspManager([
      {
        id: "fake-once",
        command: process.execPath,
        args: [entry],
        extensions: { ".ts": "typescript" },
        reuse: false,
      },
    ]);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });
    let metaCount = 0;
    // 夹具只阻塞 definition；把 references 放在它之前，才能证明已有部分结果时不会整批重放。
    const position = { line: 0, character: 13 };
    const definition = { operation: "goToDefinition", position } as const;
    const references = { operation: "findReferences", position } as const;
    const batch = manager.queryBatch!(
      {
        workspaceRoot: root,
        filePath,
        items: partial ? [references, definition] : [definition, references],
      },
      { onMeta: () => metaCount++ },
    );
    await waitForFile(join(root, "entered"));
    await rm(join(root, "gate"), { force: true });
    manager.invalidate(root, "shell");
    await writeFile(join(root, "release"), "1");
    if (partial) {
      await assert.rejects(batch, { code: "source_changed" });
      assert.equal(metaCount, 0);
    } else {
      const outcomes = await batch;
      assert.deepEqual(
        outcomes.map((item) => item.ok),
        [true, true],
      );
      assert.equal(metaCount, 1);
    }
    const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    assert.equal(events.filter((e) => e === "initialize").length, partial ? 1 : 2);
    assert.equal(events.filter((e) => e === "textDocument/references").length, 1);
  });
}

test("explicit invalidation during soft retry disconnect rejects before a cold start", async (t) => {
  {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-shell-explicit-race-")));
    const entry = join(root, "fixture.cjs");
    const filePath = join(root, "sample.ts");
    let closed = false;
    await Promise.all([
      writeFile(entry, gatedFixture),
      writeFile(filePath, "export const alpha = 1;\n"),
      writeFile(join(root, "gate"), "1"),
    ]);
    const manager = createLspManager(
      [
        {
          id: "fake-ts",
          command: process.execPath,
          args: [entry],
          extensions: { ".ts": "typescript" },
          reuse: true,
        },
      ],
      undefined,
      undefined,
      () => () => {
        closed = true;
        manager.invalidate(root, "explicit");
      },
    );
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true });
    });
    let metaCount = 0;
    const q = manager.query(
      {
        workspaceRoot: root,
        filePath,
        operation: "goToDefinition",
        position: { line: 0, character: 13 },
      },
      { onMeta: () => metaCount++ },
    );
    await waitForFile(join(root, "entered"));
    await rm(join(root, "gate"), { force: true });
    manager.invalidate(root, "shell");
    await writeFile(join(root, "release"), "1");
    await assert.rejects(q, { code: "source_changed" });
    assert.equal(closed, true);
    assert.equal(metaCount, 0, "explicit invalidation during disconnect must never emit onMeta");
    const events = (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    assert.equal(
      events.filter((e) => e === "initialize").length,
      1,
      "explicit invalidation during disconnect must not spawn a second cold server",
    );
  }
});

test("queued query preserves deterministic invalid_position error after soft invalidation", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-queued-pos-")));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "sample.ts");
  const slot = new ServerSlot(
    {
      id: "fake-ts",
      command: process.execPath,
      args: [entry],
      extensions: { ".ts": "typescript" },
    },
    root,
    root,
    undefined,
    () => {},
    () => false,
  );
  t.after(async () => {
    await slot.close();
    await rm(root, { recursive: true, force: true });
  });
  await Promise.all([
    writeFile(entry, gatedFixture),
    writeFile(filePath, "export const alpha = 1;\n"),
    writeFile(join(root, "gate"), "1"),
  ]);
  const first = slot.query({
    workspaceRoot: root,
    filePath,
    operation: "goToDefinition",
    position: { line: 0, character: 13 },
  });
  await waitForFile(join(root, "entered"));
  const badPos = slot.query({
    workspaceRoot: root,
    filePath,
    operation: "findReferences",
    position: { line: 99, character: 0 },
  });
  const captured = await slot["queue"][0]?.queuedSource;
  assert.equal(captured?.ok, false);
  await rm(join(root, "gate"));
  slot.invalidate("shell");
  await writeFile(join(root, "release"), "1");
  assert.equal((await first).status, "ok");
  await assert.rejects(badPos, { code: "invalid_position" });
});

test("SlotInvalidationState adopts only pre-entry watch invalidations and rejects later or direct ones", () => {
  const state = new SlotInvalidationState();
  state.record("explicit", 10);
  assert.equal(state.canAdoptPreEntryWatch(0, 10), true);
  assert.equal(state.canAdoptPreEntryWatch(0, 9), false);
  assert.equal(state.isResultStale(1, 1), false);

  state.record("explicit", 11);
  assert.equal(state.canAdoptPreEntryWatch(0, 10), false);
  assert.equal(state.isResultStale(1, 1), true);

  const direct = new SlotInvalidationState();
  direct.record("explicit");
  assert.equal(direct.canAdoptPreEntryWatch(0, 10), false);
});
