import assert from "node:assert/strict";
import {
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
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { LspQuery } from "@lcode/contracts";
import { createLspManager, resolveLspSlotLimits } from "./index.js";
import { realpathSync } from "node:fs";

// Standalone fixture uses byte-framed stdio with multiple responses and incoming server requests.
const fixture = String.raw`
const fs = require('node:fs');
let pending = Buffer.alloc(0), open;
function record(value) { fs.appendFileSync('events',value+'\n'); }
function send(message) {
  const frame = Buffer.from(JSON.stringify({jsonrpc:'2.0', ...message}));
  process.stdout.write('Content-Length: ' + frame.length + '\r\n\r\n');
  process.stdout.write(frame);
}
function handle({id,method,params,result,error}) {
  record(method || ('client-reply:'+(error?.code ?? result?.applied)));
  if(method==='initialize') {
    record('pid:'+process.pid);
    record('options:'+JSON.stringify(params.initializationOptions));
    record('offline:'+process.env.GOPROXY+':'+process.env.CARGO_NET_OFFLINE);
    if(fs.existsSync('config')) send({id:17,method:'workspace/configuration',params:{items:[{section:'rust-analyzer'},{section:'unknown'}]}});
    if(fs.existsSync('hold-init')) return;
    send({id,result:{capabilities:{definitionProvider:true,implementationProvider:true,referencesProvider:true,hoverProvider:true,textDocumentSync:2}}});
  } else if(id===17 && !method) record('config:'+JSON.stringify(result));
  else if(method==='textDocument/didOpen') {
    if (open) throw Error('interleaving');
    open=params.textDocument;
    if(fs.existsSync('index-failed')) send({method:'experimental/serverStatus',params:{quiescent:true,health:'error'}});
  } else if(method==='textDocument/didClose') open=undefined;
  else if(method==='textDocument/hover') {
    if(open.text==='crash' && !fs.existsSync('crashed')) {fs.writeFileSync('crashed','');process.exit(3);}
    if(open.text==='stall') return;
    if(open.text==='mutate') fs.writeFileSync(require('node:url').fileURLToPath(open.uri),'new');
    if(open.text==='bad-frame') return process.stdout.write('Content-Length: 5\r\nContent-Length: 2\r\n\r\n{}');
    send({id:99,method:'workspace/applyEdit',params:{}});
    send({id,result:{contents:[{language:'typescript',value:open.text},'😀']}});
  } else if(method==='textDocument/references') {
    if (!params.context.includeDeclaration) throw Error('missing declaration');
    const range={start:{line:0,character:0},end:{line:0,character:1}};
    const item = {uri:open.uri,range};
    send({id,result:[item,item,{uri:'https://example.invalid',range},{uri:new URL('../hidden.ts',open.uri).href,range}]});
  } else if(method==='textDocument/implementation') send({id,result:null});
  else if(method==='textDocument/definition') send({id,result:[{targetUri:open.uri,targetSelectionRange:{start:params.position,end:params.position}}]});
  else if(method==='shutdown') send({id,result:null});
  else if(method==='exit') process.exit(0);
}
process.stdin.on('data',chunk=>{
  pending=Buffer.concat([pending,chunk]);
  for (;;) {
    const separator=pending.indexOf('\r\n\r\n');
    if (separator<0) return;
    const size=Number(pending.subarray(0,separator).toString().split(':')[1]);
    const end=separator+4+size;
    if(pending.length<end) return;
    handle(JSON.parse(pending.subarray(separator+4,end)));
    pending=pending.subarray(end);
  }
});
`;

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-lsp-"));
  const entry = join(root, "fixture.cjs");
  const filePath = join(root, "示例 file.ts");
  await Promise.all([writeFile(entry, fixture), writeFile(filePath, "🌍x\r\n中文")]);
  const changes: string[] = [];
  const released = Promise.withResolvers<void>();
  const manager = createLspManager(
    [{ id: "fake", command: process.execPath, args: [entry], extensions: { ".ts": "typescript" } }],
    undefined,
    undefined,
    () => {
      changes.push("open");
      return () => {
        changes.push("close");
        released.resolve();
      };
    },
    undefined,
    undefined,
    { maxServers: 4, maxHeavyServers: 2 },
  );
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });
  const query: LspQuery = {
    filePath,
    workspaceRoot: root,
    operation: "hover",
    position: { line: 0, character: 0 },
  };
  const events = async () =>
    (await readFile(join(root, "events"), "utf8").catch(() => "")).trim().split("\n");
  return { manager, query, events, changes, released: released.promise };
}

test("LSP serializes open/query/close, normalizes locations and only exposes scoped results", async (t) => {
  const { manager, query, events } = await setup(t);
  const result = await Promise.all([
    manager.query(query),
    manager.query({ ...query, operation: "findReferences" }),
    manager.query({ ...query, operation: "goToDefinition", position: { line: 1, character: 1 } }),
    manager.query({ ...query, operation: "goToImplementation" }),
  ]);
  assert.match(result[0]!.hover!.text, /🌍x/);
  assert.equal(result[1]!.status, "partial");
  assert.equal(result[1]!.locations?.length, 1);
  assert.equal(result[1]!.locations![0]!.file_path, "示例 file.ts");
  assert.deepEqual(result[2]!.locations![0]!.range?.start, { line: 2, character: 2 });
  assert.equal(result[3]!.status, "empty");
  await Promise.all([manager.close(), manager.close()]);
  const lines = await events();
  assert.equal(lines.filter((x) => x === "initialize").length, 1);
  assert.equal(lines.filter((x) => x === "textDocument/didClose").length, 4);
  assert.ok(lines.includes("shutdown"));
  assert.ok(lines.includes("client-reply:false") || lines.includes("client-reply:-32601"));
  await assert.rejects(manager.query(query));
});

test("identical active requests share work, not caller cancellation or a future disk result", async (t) => {
  const { manager, query, events } = await setup(t);
  const caller = new AbortController();
  const first = manager.query(query, { signal: caller.signal });
  const second = manager.query(query);
  const third = manager.query(query);
  caller.abort();
  await assert.rejects(first, { name: "AbortError" });
  const [a, b] = await Promise.all([second, third]);
  assert.match(a.sourceHash!, /^[a-f0-9]{64}$/);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  assert.equal((await events()).filter((x) => x === "textDocument/hover").length, 1);
  await writeFile(query.filePath, "fresh");
  const latest = await manager.query(query);
  assert.notEqual(a.sourceHash, latest.sourceHash);
  assert.match(latest.hover!.text, /fresh/);
});

test("invalidating a slot discards the old in-flight generation, never new callers", async (t) => {
  const { manager, query } = await setup(t);
  const old = manager.query(query);
  manager.invalidate(query.workspaceRoot);
  const fresh = manager.query(query);
  await assert.rejects(old, { code: "source_changed" });
  assert.equal((await fresh).status, "ok");
});

test("invalid coordinates and paths reject before launch, writes invalidate the pool", async (t) => {
  const { manager, query, events } = await setup(t);
  await assert.rejects(manager.query({ ...query, position: { line: 0, character: 1 } }), {
    code: "invalid_position",
  });
  await assert.rejects(
    manager.query({ ...query, filePath: join(query.workspaceRoot, "..", "outside.ts") }),
    { code: "permission_denied" },
  );
  assert.equal((await events()).includes("initialize"), false);
  await manager.query(query);
  manager.invalidate(query.workspaceRoot);
  await writeFile(query.filePath, "new");
  assert.match((await manager.query(query)).hover!.text, /new/);
  assert.equal((await events()).filter((x) => x === "initialize").length, 2);
});

test(
  "idle crash, recovery and malformed frames release each transport once",
  { timeout: 10000 },
  async (t) => {
    const { manager, query, events, changes, released } = await setup(t);
    await manager.query(query);
    await manager.query(query);
    assert.deepEqual(changes, ["open"]);
    const pid = Number((await events()).find((line) => line.startsWith("pid:"))!.slice(4));
    process.kill(pid);
    await released;
    assert.deepEqual(changes, ["open", "close"]);
    await manager.query(query);
    await writeFile(query.filePath, "crash");
    assert.match((await manager.query(query)).hover!.text, /crash/);
    await writeFile(query.filePath, "bad-frame");
    await assert.rejects(manager.query(query), { code: "protocol_error" });
    assert.deepEqual(changes, ["open", "close", "open", "close", "open", "close"]);
    assert.equal((await events()).filter((x) => x === "initialize").length, 3);
  },
);

test(
  "active and queued cancellations never hang or disrupt later requests",
  { timeout: 12_000 },
  async (t) => {
    const { manager, query, events } = await setup(t);
    await writeFile(query.filePath, "stall");
    const active = new AbortController();
    const pending = assert.rejects(manager.query(query, { signal: active.signal }), {
      name: "AbortError",
    });
    while (!(await events()).includes("textDocument/hover")) await delay(10);
    const queued = new AbortController();
    const other = manager.query(query, { signal: queued.signal });
    queued.abort();
    await assert.rejects(other, { name: "AbortError" });
    active.abort();
    await pending;
    await writeFile(query.filePath, "ready");
    assert.match((await manager.query(query)).hover!.text, /ready/);
  },
);

test("source changes in flight reject stale replies, binary, UTF-8 and size limits fail before re-opening", async (t) => {
  const { manager, query, events } = await setup(t);
  await writeFile(query.filePath, "mutate");
  await assert.rejects(manager.query(query), { code: "source_changed" });
  for (const input of [Buffer.from([0xff]), Buffer.from([97, 0, 98]), Buffer.alloc(4_000_001)]) {
    await writeFile(query.filePath, input);
    await assert.rejects(manager.query(query), {
      code: input.length > 4_000_000 ? "document_too_large" : "invalid_document",
    });
  }
  assert.equal((await events()).filter((value) => value === "textDocument/didOpen").length, 1);
});

test(
  "closing during initialize rejects every waiter, releases the child and prevents resurrection",
  { timeout: 10000 },
  async (t) => {
    const { manager, query, events, changes } = await setup(t);
    await writeFile(join(query.workspaceRoot, "hold-init"), "");
    const waiting = Array.from({ length: 9 }, () =>
      assert.rejects(manager.query(query), { code: "unavailable" }),
    );
    await assert.rejects(manager.query(query), { code: "busy" });
    while (!(await events()).some((value) => value.startsWith("pid:"))) await delay(10);
    await Promise.all([manager.close(), manager.close(), ...waiting]);
    assert.deepEqual(changes, []);
    const lines = await events();
    assert.equal(lines.filter((value) => value === "initialize").length, 1);
    assert.equal(lines.includes("textDocument/didOpen"), false);
    assert.ok(lines.includes("$/cancelRequest"));
    const pid = Number(lines.find((value) => value.startsWith("pid:"))!.slice(4));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);

test("workspace and remote session identities partition instances, evicting least-recently used servers", async (t) => {
  const { manager, query, events } = await setup(t);
  const a = { ...query, workspaceIdentity: "alpha", remoteSessionId: "one" };
  const b = { ...a, remoteSessionId: "two" };
  const c = { ...a, workspaceIdentity: "beta" };
  const d = { ...a, workspaceIdentity: "gamma" };
  const e = { ...a, workspaceIdentity: "delta" };
  await manager.query(b);
  await Promise.all([manager.query(a), manager.query(c), manager.query(d)]);
  await manager.query(a);
  await manager.query(e);
  await manager.query(b);
  await manager.close();
  const lines = await events();
  assert.equal(lines.filter((value) => value === "initialize").length, 6);
  assert.equal(lines.filter((value) => value === "shutdown").length, 6);
});

test("idle timeout releases a server and a later query creates a fresh instance", async (t) => {
  const { manager, query, events, changes } = await setup(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await manager.query(query);
  t.mock.timers.tick(299_999);
  assert.ok(!(await events()).includes("shutdown"));
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await manager.query(query);
  assert.deepEqual(changes, ["open", "close", "open"]);
  await manager.close();
  const lines = await events();
  assert.equal(lines.filter((value) => value === "initialize").length, 2);
  assert.equal(lines.filter((value) => value === "shutdown").length, 2);
});

test("canonical root is rechecked before opening the source or starting a server", async (t) => {
  const { query, events } = await setup(t);
  const manager = createLspManager(
    [
      {
        id: "fake",
        command: process.execPath,
        args: [join(query.workspaceRoot, "fixture.cjs")],
        extensions: { ".ts": "typescript" },
      },
    ],
    () => join(query.workspaceRoot, "other"),
  );
  t.after(() => manager.close());
  await assert.rejects(manager.query(query), { code: "permission_denied" });
  assert.ok(!(await events()).includes("initialize"));
});

test("managed server settings survive configuration requests and cleanup follows process exit", async (t) => {
  const { query, events } = await setup(t);
  const root = query.workspaceRoot;
  const settings = { procMacro: { enable: false } };
  await writeFile(join(root, "config"), "");
  let cleaned = 0;
  const manager = createLspManager([
    {
      id: "fixture",
      command: process.execPath,
      args: [],
      extensions: { ".ts": "typescript" },
      initializationOptions: settings,
      settings: { "rust-analyzer": settings },
      reuse: false,
      prepare: async (cwd) => ({
        args: [join(cwd, "fixture.cjs")],
        cleanup: async () => {
          const pid = Number((await events()).find((x) => x.startsWith("pid:"))!.slice(4));
          assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
          cleaned++;
        },
      }),
    },
  ]);
  t.after(() => manager.close());
  await manager.query(query);
  assert.equal(cleaned, 1);
  const lines = await events();
  assert.ok(lines.includes(`options:${JSON.stringify(settings)}`));
  assert.ok(lines.includes(`config:${JSON.stringify([settings, null])}`));
  assert.ok(lines.includes("offline:off:true"));
});

test("pressure evicts only idle servers; queued work stays serialized", async (t) => {
  const { query, events } = await setup(t);
  let pressure = false;
  const manager = createLspManager(
    [
      {
        id: "fixture",
        command: process.execPath,
        args: [join(query.workspaceRoot, "fixture.cjs")],
        extensions: { ".ts": "typescript" },
      },
    ],
    undefined,
    () => pressure,
  );
  t.after(() => manager.close());
  await manager.query(query);
  pressure = true;
  await Promise.all([manager.query(query), manager.query(query)]);
  await manager.close();
  const lines = await events();
  assert.equal(lines.filter((x) => x === "initialize").length, 2);
  assert.equal(lines.filter((x) => x === "shutdown").length, 2);
});

test("heavy reusable server is reaped after five idle minutes", async (t) => {
  const { query, events } = await setup(t);
  const manager = createLspManager(
    [
      {
        id: "heavy",
        command: process.execPath,
        args: [join(query.workspaceRoot, "fixture.cjs")],
        extensions: { ".ts": "typescript" },
        reuse: true,
        heavy: true,
      },
    ],
    undefined,
    () => false,
  );
  t.after(() => manager.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await manager.query(query);
  t.mock.timers.tick(299_999);
  assert.ok(!(await events()).includes("shutdown"));
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await manager.query(query);
  await manager.close();
  assert.equal((await events()).filter((s) => s === "shutdown").length, 2);
});

test("failed project load is unavailable, not a successful empty Rust result", async (t) => {
  const { query, events } = await setup(t);
  await writeFile(join(query.workspaceRoot, "index-failed"), "");
  const manager = createLspManager([
    {
      id: "rust-analyzer",
      waitForRust: true,
      command: process.execPath,
      args: [join(query.workspaceRoot, "fixture.cjs")],
      extensions: { ".ts": "rust" },
    },
  ]);
  t.after(() => manager.close());
  await assert.rejects(manager.query({ ...query, operation: "goToImplementation" }), {
    code: "unavailable",
  });
  assert.ok(!(await events()).includes("textDocument/implementation"));
});

test("resolveLspSlotLimits scales by host RAM and honors clamped LCODE_LSP_MAX_SERVERS override", () => {
  const gib = 1024 * 1024 * 1024;
  assert.deepEqual(resolveLspSlotLimits(4 * gib, {}), { maxServers: 4, maxHeavyServers: 2 });
  assert.deepEqual(resolveLspSlotLimits(8 * gib, {}), { maxServers: 6, maxHeavyServers: 3 });
  assert.deepEqual(resolveLspSlotLimits(16 * gib, {}), { maxServers: 8, maxHeavyServers: 4 });
  assert.deepEqual(resolveLspSlotLimits(32 * gib, {}), { maxServers: 12, maxHeavyServers: 6 });
  assert.deepEqual(resolveLspSlotLimits(64 * gib, {}), { maxServers: 12, maxHeavyServers: 6 });
  assert.deepEqual(resolveLspSlotLimits(64 * gib, { LCODE_LSP_MAX_SERVERS: "10" }), {
    maxServers: 10,
    maxHeavyServers: 5,
  });
  assert.deepEqual(resolveLspSlotLimits(64 * gib, { LCODE_LSP_MAX_SERVERS: "1" }), {
    maxServers: 2,
    maxHeavyServers: 1,
  });
  assert.deepEqual(resolveLspSlotLimits(4 * gib, { LCODE_LSP_MAX_SERVERS: "99" }), {
    maxServers: 16,
    maxHeavyServers: 8,
  });
  assert.deepEqual(resolveLspSlotLimits(16 * gib, { LCODE_LSP_MAX_SERVERS: "invalid" }), {
    maxServers: 8,
    maxHeavyServers: 4,
  });
});

for (const mode of [
  "single",
  "batch",
  "manifest",
  "unrelated",
  "no project",
  "late writer",
] as const) {
  test(`pending LSP admission through capacity eviction: ${mode}`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-admission-")));
    const query = {
      workspaceRoot: root,
      filePath: "a.ts",
      operation: "hover" as const,
      position: { line: 0, character: 0 },
    };
    const events = async () => (await readFile(join(root, "events"), "utf8")).trim().split("\n");
    const target = join(root, "a.go");
    const entry = join(root, "fixture.cjs");
    await writeFile(entry, fixture);
    await writeFile(join(root, "a.ts"), "first");
    await writeFile(target, "package main");
    let writer = false;
    let reported = 0;
    const manager = createLspManager(
      [
        {
          id: "first",
          command: process.execPath,
          args: [entry],
          extensions: { ".ts": "typescript" },
          heavy: true,
        },
        {
          id: "next",
          command: process.execPath,
          args: [entry],
          extensions: { ".go": "go" },
          projectRootMode: mode === "no project" ? undefined : "go",
          heavy: mode === "single",
        },
      ],
      undefined,
      () => false,
      ({ serverId }) =>
        () => {
          if (serverId !== "first") return;
          if (mode === "manifest") manager.notifyFilesChanged?.([join(root, "go.work")], root);
          else if (mode === "unrelated") manager.invalidate(join(root, "other"));
          else if (mode === "late writer") {
            manager.invalidate(root, "shell");
            writer = true;
          } else manager.invalidate(root);
        },
      undefined,
      undefined,
      { maxServers: mode === "single" ? 2 : 1, maxHeavyServers: 1, hasActiveWrites: () => writer },
    );
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    await manager.query(query);
    const options = { onMeta: () => reported++ };
    const pending =
      mode === "batch"
        ? manager.queryBatch!(
            {
              filePath: target,
              workspaceRoot: root,
              items: [{ operation: "hover", position: query.position }],
            },
            options,
          )
        : manager.query({ ...query, filePath: target }, options);
    if (mode === "unrelated") {
      await pending;
      assert.equal(reported, 1);
    } else {
      await assert.rejects(pending, { code: "source_changed" });
      assert.equal(reported, 0);
      assert.equal((await events()).filter((line) => line === "initialize").length, 1);
      writer = false;
      assert.equal((await manager.query({ ...query, filePath: target })).status, "ok");
    }
  });
}

test("authorized junction retarget releases the previous root before serving the new one", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-junction-retarget-")));
  await writeFile(join(root, "fixture.cjs"), fixture);
  const query = { operation: "hover" as const, position: { line: 0, character: 0 } };
  const a = join(root, "a"),
    b = join(root, "b"),
    alias = join(root, "link");
  for (const dir of [a, b]) {
    await mkdir(dir);
    await writeFile(join(dir, "test.ts"), dir === a ? "first" : "second");
  }
  const connections: string[] = [];
  const manager = createLspManager(
    [
      {
        id: "fixture",
        command: process.execPath,
        args: [join(root, "fixture.cjs")],
        extensions: { ".ts": "typescript" },
      },
    ],
    (path) => {
      const canonical = realpathSync(path);
      return canonical === a || canonical === b ? canonical : undefined;
    },
    () => false,
    ({ root: opened }) => {
      connections.push(opened);
      return () => {
        connections.push("closed");
      };
    },
  );
  await symlink(a, alias, "junction");
  t.after(async () => {
    await manager.close();
    await rm(alias, { force: true, recursive: true });
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const target = { ...query, workspaceRoot: alias, filePath: "test.ts" };
  assert.match((await manager.query(target)).hover!.text, /first/);
  await unlink(alias);
  await symlink(b, alias, "junction");
  assert.equal(await realpath(alias), b);
  const [outcome] = await manager.queryBatch!({
    ...target,
    items: [{ operation: "hover", position: query.position }],
  });
  assert.ok(outcome?.ok);
  assert.match(outcome.result.hover!.text, /second/);
  assert.match((await manager.query(target)).hover!.text, /second/);
  assert.deepEqual(connections, [a, "closed", b]);
});

test("heavy slot cap evicts the oldest idle heavy server without evicting a warm lightweight server", async (t) => {
  const { query, events } = await setup(t);
  const root = query.workspaceRoot;
  const entry = join(root, "fixture.cjs");
  const pyFile = join(root, "a.py");
  const goFile = join(root, "a.go");
  await Promise.all([writeFile(pyFile, "x = 1"), writeFile(goFile, "package main")]);
  const evicted: string[] = [];
  const manager = createLspManager(
    [
      { id: "ts", command: process.execPath, args: [entry], extensions: { ".ts": "typescript" } },
      {
        id: "py",
        command: process.execPath,
        args: [entry],
        extensions: { ".py": "python" },
        heavy: true,
      },
      {
        id: "go",
        command: process.execPath,
        args: [entry],
        extensions: { ".go": "go" },
        heavy: true,
      },
    ],
    undefined,
    () => false,
    undefined,
    undefined,
    (event) => {
      if (event.type === "evicted" && event.reason === "capacity") evicted.push(event.serverId);
    },
    { maxServers: 4, maxHeavyServers: 1 },
  );
  t.after(() => manager.close());

  // Warm ts first (oldest lastUsed), then py (heavy), then go (heavy -> must evict py, not ts!)
  await manager.query(query);
  await manager.query({ ...query, filePath: pyFile });
  await manager.query({ ...query, filePath: goFile });
  assert.deepEqual(evicted, ["py"]);
  // ts is still warm: querying ts again does NOT trigger a 4th initialize
  await manager.query(query);
  await manager.close();
  assert.equal((await events()).filter((line) => line === "initialize").length, 3);
});

test("invalidating or notifying workspace B never aborts in-flight project root resolution on workspace A", async (t) => {
  const rootA = await mkdtemp(join(tmpdir(), "lcode-lsp-iso-a-"));
  const rootB = await mkdtemp(join(tmpdir(), "lcode-lsp-iso-b-"));
  const entry = join(rootA, "server.cjs");
  const mainA = join(rootA, "main.go");
  const goModA = join(rootA, "go.mod");
  const goModB = join(rootB, "go.mod");
  await Promise.all([
    writeFile(entry, fixture),
    writeFile(goModA, "module demo.test/a\n\ngo 1.22\n"),
    writeFile(mainA, "package main\nfunc main() {}\n"),
    writeFile(goModB, "module demo.test/b\n\ngo 1.22\n"),
  ]);
  const manager = createLspManager([
    {
      id: "gopls",
      command: process.execPath,
      args: [entry],
      extensions: { ".go": "go" },
      projectRootMode: "go",
    },
  ]);
  t.after(async () => {
    await manager.close();
    await Promise.all([
      rm(rootA, { recursive: true, force: true }),
      rm(rootB, { recursive: true, force: true }),
    ]);
  });

  // 1. Single query on workspace A while workspace B invalidates & notifies go.mod changes
  const singleA = manager.query({
    operation: "hover",
    workspaceRoot: rootA,
    filePath: mainA,
    position: { line: 0, character: 0 },
  });
  manager.invalidate(rootB);
  manager.notifyFilesChanged?.([goModB], rootB);
  manager.notifyFilesChanged?.([goModB]);
  assert.equal((await singleA).status, "ok");

  // 2. Batch query on workspace A while workspace B invalidates & notifies go.mod changes
  const batchA = manager.queryBatch!({
    workspaceRoot: rootA,
    filePath: mainA,
    items: [{ operation: "hover", position: { line: 0, character: 0 } }],
  });
  manager.invalidate(rootB);
  manager.notifyFilesChanged?.([goModB], rootB);
  manager.notifyFilesChanged?.([goModB]);
  const batchOutcomes = await batchA;
  assert.equal(batchOutcomes[0]!.ok, true);

  // 3. Invalidating workspace A itself during resolution MUST still reject with source_changed
  const selfInvalidated = manager.query({
    operation: "hover",
    workspaceRoot: rootA,
    filePath: mainA,
    position: { line: 0, character: 0 },
  });
  manager.invalidate(rootA);
  await assert.rejects(selfInvalidated, { code: "source_changed" });
});

test(
  "clean caller abort preserves warm reusable server until unsettled cancel limit",
  { timeout: 12_000 },
  async (t) => {
    const { manager, query, events } = await setup(t);
    // 1. 预热连接
    assert.match((await manager.query(query)).hover!.text, /🌍x/);
    assert.equal((await events()).filter((line) => line === "initialize").length, 1);

    // 2. 模拟编辑诊断短预算外部 AbortSignal：单次取消后保留热连接，下一次查询直接复用。
    await writeFile(query.filePath, "stall");
    const firstAbort = new AbortController();
    const stalled = assert.rejects(manager.query(query, { signal: firstAbort.signal }), {
      name: "AbortError",
    });
    while ((await events()).filter((line) => line === "textDocument/hover").length < 2)
      await delay(10);
    firstAbort.abort();
    await stalled;

    await writeFile(query.filePath, "warm-after-abort");
    let reusedFlag: boolean | undefined;
    const warm = await manager.query(query, { onMeta: (meta) => (reusedFlag = meta.reused) });
    assert.match(warm.hover!.text, /warm-after-abort/);
    assert.equal(reusedFlag, true);
    assert.equal((await events()).filter((line) => line === "initialize").length, 1);

    // 3. 连续积累达到未结算取消上限（4 次服务端永不响应）时，安全断开并重建连接。
    await writeFile(query.filePath, "stall");
    for (let i = 0; i < 3; i++) {
      const ac = new AbortController();
      const targetHoverCount = 4 + i;
      const pending = assert.rejects(manager.query(query, { signal: ac.signal }), {
        name: "AbortError",
      });
      while (
        (await events()).filter((line) => line === "textDocument/hover").length < targetHoverCount
      )
        await delay(10);
      ac.abort();
      await pending;
    }
    await writeFile(query.filePath, "restarted-after-limit");
    let afterLimitReused: boolean | undefined;
    const recovered = await manager.query(query, {
      onMeta: (meta) => (afterLimitReused = meta.reused),
    });
    assert.match(recovered.hover!.text, /restarted-after-limit/);
    assert.equal(afterLimitReused, false);
    assert.equal((await events()).filter((line) => line === "initialize").length, 2);
  },
);

test(
  "caller abort during initialize still disconnects incomplete server",
  { timeout: 10_000 },
  async (t) => {
    const { manager, query, events } = await setup(t);
    await writeFile(join(query.workspaceRoot, "hold-init"), "");
    const ac = new AbortController();
    const pending = assert.rejects(manager.query(query, { signal: ac.signal }), {
      name: "AbortError",
    });
    while (!(await events()).includes("initialize")) await delay(10);
    ac.abort();
    await pending;

    await unlink(join(query.workspaceRoot, "hold-init"));
    assert.match((await manager.query(query)).hover!.text, /🌍x/);
    assert.equal((await events()).filter((line) => line === "initialize").length, 2);
  },
);
