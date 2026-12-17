import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { LanguageConnection } from "./connection.js";
import { queryDiagnostics } from "./diagnostics.js";
import { queryDocument } from "./query-document.js";

const uri = pathToFileURL(join(tmpdir(), "文件 name.ts")).href;
const item = {
  range: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } },
  message: "Type mismatch",
  code: 2322,
  source: "ts",
};
const pull = { diagnosticProvider: { identifier: "fixture" } };
const tsCaps = { executeCommandProvider: { commands: ["typescript.tsserverRequest"] } };
const signal = new AbortController().signal;

function report(value: unknown, caps: Record<string, unknown> = pull) {
  const connection = {
    async request(method: string, params: unknown, current: AbortSignal) {
      assert.equal(method, "textDocument/diagnostic");
      assert.deepEqual(params, { textDocument: { uri }, identifier: "fixture" });
      assert.equal(current, signal);
      return value;
    },
    bundledTypeScript: true,
  } as LanguageConnection;
  return queryDiagnostics(connection, caps, uri, 7, signal);
}

test("full document pull wins over extensions and excludes related documents and opaque data", async () => {
  const result = await report(
    {
      kind: "full",
      items: [{ ...item, data: "private", relatedInformation: [{ uri }] }],
      relatedDocuments: { [uri]: { kind: "full", items: [item] } },
    },
    { ...pull, ...tsCaps },
  );
  assert.deepEqual(result, {
    operation: "diagnostics",
    version: 7,
    status: "ok",
    omitted: 0,
    truncated: false,
    diagnostics: [
      {
        range: { start: { line: 2, character: 3 }, end: { line: 2, character: 8 } },
        severity: 1,
        message: item.message,
        code: "2322",
        source: "ts",
      },
    ],
  });
  assert.equal((await report({ kind: "full", items: [] })).status, "empty");
});

test("missing reports, unchanged without a previous result and malformed diagnostics never mean clean", async () => {
  for (const bad of [null, {}, { kind: "unchanged", resultId: "old", items: [] }, { kind: "full" }])
    await assert.rejects(report(bad), { code: "malformed_response" });
  for (const bad of [
    { severity: 0 },
    { severity: 1.5 },
    { severity: 5 },
    { message: "" },
    { source: 1 },
    { message: {} },
    { code: [] },
    { range: { start: item.range.end, end: item.range.start } },
    { range: { start: { line: -1, character: 0 }, end: item.range.end } },
  ])
    await assert.rejects(report({ kind: "full", items: [{ ...item, ...bad }] }), {
      code: "malformed_response",
    });
});

test("absolute paths in message, code and source never leave the target host while preserving module errors", async () => {
  const result = await report({
    kind: "full",
    items: [
      {
        ...item,
        message: "See file:///private/f.ts",
        source: String.raw`C:\private folder\a`,
        code: "/home/private",
      },
      { ...item, message: String.raw`Invalid: \\host\private\item.ts` },
      { ...item, message: "Cannot import from /private/project name/f.ts" },
      {
        ...item,
        message: "Cannot find module '@lcode/shared' or './utils/helper.js'.",
      },
      {
        ...item,
        message: `Module '"E:/private/repo/foo.ts"' has no exported member 'bar'.`,
      },
    ],
  });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reasons, ["scope_filtered"]);
  assert.equal(result.truncated, false);
  assert.doesNotMatch(JSON.stringify(result), /private|file:|host|folder|project name/u);
  const messages = (result.diagnostics ?? []).map((diag) => diag.message);
  assert.ok(messages.includes("Cannot find module '@lcode/shared' or './utils/helper.js'."));
  assert.ok(messages.some((message) => /has no exported member 'bar'/.test(message)));
});

test("diagnostics bound fields, count and serialized bytes including JSON escaping", async () => {
  const count = await report({ kind: "full", items: Array(52).fill(item) });
  assert.equal(count.diagnostics?.length, 50);
  assert.equal(count.omitted, 2);
  assert.deepEqual(count.reasons, ["location_limit"]);
  const long = "x" + "\u{1F30F}".repeat(600);
  const result = await report({
    kind: "full",
    items: [
      {
        ...item,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        severity: 4,
        message: long,
        code: long,
        source: long,
      },
      ...Array(49).fill({
        ...item,
        range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } },
        message: '中文"'.repeat(340),
      }),
    ],
  });
  const first = result.diagnostics![0]!;
  assert.equal(first.severity, 4);
  assert.equal(first.message.length, 1023);
  assert.equal(first.code?.length, 79);
  assert.equal(first.source?.length, 79);
  assert.equal(result.status, "partial");
  assert.equal(result.truncated, true);
  assert.deepEqual(result.reasons, ["output_limit"]);
  assert.ok(result.omitted > 0);
  assert.equal(result.diagnostics!.length + result.omitted, 50);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024);
});

test("the bundled TypeScript extension cannot turn a failed phase into a clean report", async () => {
  const phases: string[] = [];
  const connection = {
    bundledTypeScript: true,
    async request(method: string, params: { command: string; arguments: [string] }) {
      assert.equal(method, "workspace/executeCommand");
      assert.equal(params.command, "typescript.tsserverRequest");
      const [command] = params.arguments;
      phases.push(command);
      return { command, type: "response", success: phases.length === 1, body: [] };
    },
  } as unknown as LanguageConnection;
  await assert.rejects(queryDiagnostics(connection, tsCaps, uri, 3, signal), {
    code: "server_error",
  });
  assert.deepEqual(phases, ["syntacticDiagnosticsSync", "semanticDiagnosticsSync"]);
});

// 每次请求先发指定的通知，再回同 ID 作为屏障，不靠 sleep 猜测处理顺序。
const server = String.raw`
let bytes = Buffer.alloc(0);
function send(message) {
  const body = JSON.stringify({jsonrpc:"2.0", ...message});
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
process.stdin.on("data", chunk => {
  bytes = Buffer.concat([bytes, chunk]);
  for (;;) {
    const start = bytes.indexOf("\r\n\r\n") + 4;
    if (start < 4) return;
    const size = Number(/Content-Length: (\d+)/.exec(bytes.toString("ascii", 0, start))[1]);
    if (bytes.length < start + size) return;
    const {id, method, params} = JSON.parse(bytes.toString("utf8", start, start + size));
    bytes = bytes.subarray(start + size);
    if (method === "exit" || method === "stop") process.exit(0);
    if (method === "publish") for (const report of params)
      send({method:"textDocument/publishDiagnostics", params:report});
    if (method === "health") send({method:"experimental/serverStatus",params});
    if (method === "textDocument/hover") {
      if (params.position.character === 1) send({method:"experimental/serverStatus",params:{quiescent:true,health:"warning"}});
      if (params.position.character === 2) send({method:"experimental/serverStatus",params:{quiescent:false,health:"ok"}});
    }
    if (method === "textDocument/diagnostic") {
      send({id, result:{kind:"full",items:[]}});
      continue;
    }
    if (method === "textDocument/references") {
      const range={start:{line:0,character:0},end:{line:0,character:1}};
      send({id,result:[{uri:params.textDocument.uri,range},{uri:"file:///outside/filtered.rs",range}]});
      continue;
    }
    if (id !== undefined) send({id, result:null});
  }
});`;

async function fixture(
  t: TestContext,
  bundledTypeScript = false,
  waitForRust = false,
  options?: { allowUnversionedPushDiagnostics?: boolean; reuse?: boolean },
) {
  const deadline = AbortSignal.timeout(6000);
  const connection = await LanguageConnection.start(
    {
      id: "fixture",
      command: process.execPath,
      args: ["-e", server],
      waitForRust,
      ...(bundledTypeScript ? { tsserverPath: "fixture" } : {}),
      ...(options?.allowUnversionedPushDiagnostics
        ? { allowUnversionedPushDiagnostics: true }
        : {}),
      ...(options?.reuse !== undefined ? { reuse: options.reuse } : {}),
      extensions: { ".ts": "typescript" },
    },
    tmpdir(),
    deadline,
  );
  t.after(() => connection.close());
  function open(version: number) {
    connection.notify("textDocument/didOpen", {
      textDocument: { uri, version, text: "", languageId: "typescript" },
    });
  }
  const close = () => connection.notify("textDocument/didClose", { textDocument: { uri } });
  const publish = (...params: unknown[]) => connection.request("publish", params, deadline);
  return { connection, deadline, open, close, publish };
}

test("non-Rust connections ignore unrelated experimental status payloads", async (t) => {
  const { connection, deadline } = await fixture(t);
  await connection.request("health", { quiescent: true, health: "custom" }, deadline);
  assert.equal(connection.failure, undefined);
});

test("Rust warnings preserve usable results, do not leak details and recover on the same connection", async (t) => {
  const { connection, deadline } = await fixture(t, false, true);
  const health = (health: string) =>
    connection.request(
      "health",
      { quiescent: true, health, message: "private workspace URL" },
      deadline,
    );
  const filePath = import.meta.filename;
  const root = import.meta.dirname;
  let version = 0;
  const run = (operation: "diagnostics" | "impact" | "hover", character = 0) =>
    queryDocument(
      connection,
      { referencesProvider: true, diagnosticProvider: true, hoverProvider: true },
      {
        id: "rust-analyzer",
        command: "fixture",
        args: [],
        extensions: { ".ts": "rust" },
        waitForRust: true,
      },
      { operation, position: { line: 0, character }, filePath, workspaceRoot: root },
      { root, uri: pathToFileURL(filePath).href, text: "fn run() {}" },
      ++version,
      deadline,
    );
  await health("warning");
  const diagnostics = await run("diagnostics");
  assert.equal(diagnostics.status, "partial");
  assert.deepEqual(diagnostics.diagnostics, []);
  assert.deepEqual(diagnostics.reasons, ["rust_workspace_incomplete"]);
  assert.equal(diagnostics.truncated, false);
  assert.equal(diagnostics.omitted, 0);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private workspace/);
  const result = await run("impact");
  assert.equal(result.locations?.length, 1);
  assert.deepEqual(
    new Set(result.reasons),
    new Set(["unsupported", "scope_filtered", "rust_workspace_incomplete"]),
  );
  await health("ok");
  assert.equal((await run("hover")).status, "empty");
  assert.equal((await run("hover", 1)).status, "partial");
  await health("ok");
  assert.equal((await run("hover", 2)).status, "partial");
  await health("ok");
  assert.equal((await run("diagnostics")).status, "empty");
  await health("error");
  await assert.rejects(run("hover"), { code: "unavailable" });
});

test("inferred project documents never replace or close the primary diagnostic subscription", async (t) => {
  const { connection, open, close, publish, deadline } = await fixture(t, true);
  open(1);
  const other = { uri: uri + ".js", version: 1, text: "", languageId: "javascript" };
  connection.notify("textDocument/didOpen", { textDocument: other });
  await publish(
    { uri, version: 1, diagnostics: [item] },
    { uri: other.uri, version: 1, diagnostics: [] },
  );
  connection.notify("textDocument/didClose", { textDocument: { uri: other.uri } });
  const result = await queryDiagnostics(connection, {}, uri, 1, deadline);
  assert.equal(result.diagnostics?.[0]?.code, "2322");
  close();
});

test("an oversized auxiliary frame invalidates the connection and its pending analysis", async (t) => {
  const { connection, open, deadline } = await fixture(t, true);
  open(1);
  const pending = connection.waitForAnalysis(uri, 1, deadline);
  const other = {
    uri: uri + ".js",
    version: 1,
    text: " ".repeat(16_000_000),
    languageId: "javascript",
  };
  assert.throws(() => connection.notify("textDocument/didOpen", { textDocument: other }), {
    code: "protocol_error",
  });
  assert.equal(connection.failure?.code, "protocol_error");
  await assert.rejects(pending, { code: "protocol_error" });
});

test("push matches only the open file and version, even with early, replaced and late notifications", async (t) => {
  const { connection, open, close, publish, deadline } = await fixture(t);
  open(1);
  await publish({ uri, version: 1, diagnostics: [item] }, { uri, version: 1, diagnostics: [] });
  assert.equal((await queryDiagnostics(connection, {}, uri, 1, deadline)).status, "empty");
  close();
  await publish({ uri, version: 2, diagnostics: [] });
  open(2);
  const result = queryDiagnostics(connection, tsCaps, uri, 2, deadline);
  await publish(
    { uri, version: 1, diagnostics: [] },
    { uri, version: 3, diagnostics: [] },
    { uri, diagnostics: [] },
    { uri: uri + ".other", version: 2, diagnostics: [] },
    { uri: uri + "#fragment", version: 2, diagnostics: [] },
    { uri: "untitled:invalid", version: 2, diagnostics: [] },
  );
  await publish({ uri: uri.replace("%20", " "), version: 2, diagnostics: [item] });
  assert.equal((await result).diagnostics?.[0]?.code, "2322");
  close();
  open(3);
  await publish({ uri, version: 3 });
  await assert.rejects(queryDiagnostics(connection, {}, uri, 3, deadline), {
    code: "malformed_response",
  });
});

test("unversioned or absent pushes cannot settle a query; abort and exit release waiters", async (t) => {
  const { connection, open, close, publish, deadline } = await fixture(t);
  open(1);
  const controller = new AbortController();
  const pending = queryDiagnostics(connection, {}, uri, 1, controller.signal);
  await publish({ uri, diagnostics: [] });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  close();
  open(2);
  const exited = queryDiagnostics(connection, {}, uri, 2, deadline);
  connection.notify("stop");
  await assert.rejects(exited, { code: "server_exited" });
  assert.equal(getEventListeners(deadline, "abort").length, 0);
});

test("a silent push server times out and didClose rejects an outstanding waiter", async (t) => {
  const { connection, open, close, deadline } = await fixture(t);
  open(1);
  const timeout = AbortSignal.timeout(10);
  await assert.rejects(queryDiagnostics(connection, {}, uri, 1, timeout), { name: "TimeoutError" });
  assert.equal(getEventListeners(timeout, "abort").length, 0);
  close();
  open(2);
  const pending = queryDiagnostics(connection, {}, uri, 2, deadline);
  close();
  await assert.rejects(pending, { code: "protocol_error" });
  assert.equal(getEventListeners(deadline, "abort").length, 0);
});

test("allowUnversionedPushDiagnostics accepts versionless publishDiagnostics across reused versions while rejecting wrong versions and generic servers", async (t) => {
  // Built-in JDT LS (allowUnversionedPushDiagnostics: true): accepts versionless push across v1/v2 reuse, still rejects wrong explicit version
  const jdtls = await fixture(t, false, false, {
    allowUnversionedPushDiagnostics: true,
    reuse: true,
  });
  jdtls.open(1);
  await jdtls.publish({ uri, version: 2, diagnostics: [] });
  await jdtls.publish({ uri, diagnostics: [item] });
  const round1 = await queryDiagnostics(jdtls.connection, {}, uri, 1, jdtls.deadline);
  assert.equal(round1.status, "ok");
  assert.equal(round1.diagnostics?.[0]?.code, "2322");
  jdtls.close();

  jdtls.open(2);
  await jdtls.publish({ uri, version: 1, diagnostics: [item] });
  await jdtls.publish({ uri, diagnostics: [] });
  const round2 = await queryDiagnostics(jdtls.connection, {}, uri, 2, jdtls.deadline);
  assert.equal(round2.status, "empty");
  assert.deepEqual(round2.diagnostics, []);
  jdtls.close();

  // Generic server without allowUnversionedPushDiagnostics never settles on versionless pushes
  const generic = await fixture(t, false, false, {
    allowUnversionedPushDiagnostics: false,
    reuse: true,
  });
  generic.open(1);
  const controller = new AbortController();
  const pending = queryDiagnostics(generic.connection, {}, uri, 1, controller.signal);
  await generic.publish({ uri, diagnostics: [item] });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  generic.close();
});

test("Report sorts diagnostics canonically before offset slicing so reordered server pages never duplicate or drop items", async () => {
  const all70 = Array.from({ length: 70 }, (_, i) => ({
    range: { start: { line: i, character: 0 }, end: { line: i, character: 3 } },
    severity: 1,
    source: "ts",
    code: "2322",
    message: `err-${String(i).padStart(3, "0")}`,
  }));
  const page0Conn = {
    async request() {
      return { kind: "full", items: all70 };
    },
  } as unknown as LanguageConnection;
  const page1ReversedConn = {
    async request() {
      return { kind: "full", items: [...all70].reverse() };
    },
  } as unknown as LanguageConnection;

  const p0 = await queryDiagnostics(page0Conn, { diagnosticProvider: true }, uri, 1, signal, 0);
  const p1 = await queryDiagnostics(
    page1ReversedConn,
    { diagnosticProvider: true },
    uri,
    1,
    signal,
    50,
  );
  assert.equal(p0.diagnostics?.length, 50);
  assert.equal(p0.omitted, 20);
  assert.equal(p1.diagnostics?.length, 20);
  assert.equal(p1.omitted, 0);
  const combined = [...p0.diagnostics!, ...p1.diagnostics!].map((d) => d.message);
  assert.equal(new Set(combined).size, 70);
  assert.equal(combined[0], "err-000");
  assert.equal(combined[69], "err-069");
});

test("Audit-09: Report breaks localeCompare ties by raw UTF-16 code units for NFC vs NFD messages across pages", async () => {
  const base49 = Array.from({ length: 49 }, (_, i) => ({
    range: { start: { line: i, character: 0 }, end: { line: i, character: 2 } },
    severity: 1,
    source: "ts",
    code: "2322",
    message: `err-${String(i).padStart(3, "0")}`,
  }));
  const sharedRange = { start: { line: 49, character: 0 }, end: { line: 49, character: 2 } };
  const nfc = { range: sharedRange, severity: 1, source: "ts", code: "2322", message: "\u00e9" };
  const nfd = { range: sharedRange, severity: 1, source: "ts", code: "2322", message: "e\u0301" };

  const orderA = [...base49, nfc, nfd];
  const orderB = [...base49, nfd, nfc];
  const connFor = (items: unknown[]) =>
    ({
      async request() {
        return { kind: "full", items };
      },
    }) as unknown as LanguageConnection;

  const p0 = await queryDiagnostics(
    connFor(orderA),
    { diagnosticProvider: true },
    uri,
    1,
    signal,
    0,
  );
  const p1 = await queryDiagnostics(
    connFor(orderB),
    { diagnosticProvider: true },
    uri,
    1,
    signal,
    50,
  );
  assert.equal(p0.diagnostics?.length, 50);
  assert.equal(p0.omitted, 1);
  assert.equal(p1.diagnostics?.length, 1);
  assert.equal(p1.omitted, 0);
  const msgs = [...p0.diagnostics!, ...p1.diagnostics!].map((d) => d.message);
  assert.equal(new Set(msgs).size, 51);
  assert.equal(msgs[49], "e\u0301");
  assert.equal(msgs[50], "\u00e9");

  // 验证排序完全脱离系统 locale（如德语/瑞典语 locale 对 "ä" 与 "z"、以及大小写顺序的差异），恒按 UTF-16 码元定序
  const localeMix = ["\u00e9", "z", "Z", "\u00e4", "a", "e\u0301"].map((message) => ({
    range: sharedRange,
    severity: 1,
    source: "ts",
    code: "2322",
    message,
  }));
  const mixed = await queryDiagnostics(
    connFor(localeMix),
    { diagnosticProvider: true },
    uri,
    1,
    signal,
    0,
  );
  assert.deepEqual(
    mixed.diagnostics?.map((d) => d.message),
    ["Z", "a", "e\u0301", "z", "\u00e4", "\u00e9"],
  );
});
