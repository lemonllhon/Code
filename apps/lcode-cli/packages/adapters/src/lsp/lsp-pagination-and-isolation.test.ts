import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLspManager } from "./index.js";
import { createLiveLsp } from "./live.js";

const javaIncompleteFixtureServer = String.raw`
let pending = Buffer.alloc(0);
let starts = 0;
const openDocs = new Map();
function sendRaw(obj) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...obj });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
function parseSymbolsForJava(uri, text) {
  const lines = text.split(/\r?\n/);
  const syms = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\b(?:protected|public|private)\s+[A-Za-z0-9_<>]+\s+([A-Za-z0-9_]+)\s*\(/);
    if (m) {
      const col = lines[i].indexOf(m[1]);
      let endLine = i;
      while (endLine < lines.length - 1 && !lines[endLine].includes("}")) endLine++;
      syms.push({
        name: m[1] + "(ExternalUser)",
        kind: 6,
        range: { start: { line: i, character: 0 }, end: { line: endLine, character: lines[endLine].length } },
        selectionRange: { start: { line: i, character: col }, end: { line: i, character: col + m[1].length } },
      });
    }
  }
  return syms;
}
function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    starts++;
    sendRaw({
      id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          typeDefinitionProvider: true,
          implementationProvider: true,
          referencesProvider: true,
          callHierarchyProvider: true,
          hoverProvider: true,
          documentSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (method === "initialized") {
    sendRaw({ method: "language/status", params: { type: "ServiceReady", message: "ServiceReady" } });
    return;
  }
  if (method === "textDocument/didOpen") {
    const doc = params.textDocument;
    openDocs.set(doc.uri, doc.text);
    const diags = [];
    if (doc.uri.endsWith("ManyDiagnostics.java")) {
      for (let i = 0; i < 65; i++) {
        diags.push({
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
          severity: 1,
          code: String(1000 + i),
          source: "Java",
          message: "Synthetic unresolved type #" + i,
        });
      }
    }
    sendRaw({ method: "textDocument/publishDiagnostics", params: { uri: doc.uri, diagnostics: diags } });
    return;
  }
  if (method === "textDocument/didClose") {
    openDocs.delete(params.textDocument.uri);
    return;
  }
  if (method === "textDocument/typeDefinition") {
    // Line 0 simulates LSP4J omitted-null binary JAR frame {"jsonrpc":"2.0","id":N}; other lines simulate JDT -32603
    if (params.position.line === 0) {
      sendRaw({ id });
    } else {
      sendRaw({ id, error: { code: -32603, message: "Internal error resolving type" } });
    }
    return;
  }
  if (method === "textDocument/references") {
    if (params.position.line === 99) {
      sendRaw({ id, error: { code: -32603, message: "Simulated references failure" } });
      return;
    }
    // Simulate JDT SearchEngine missing callers due to unresolved external parameter binding
    sendRaw({ id, result: [] });
    return;
  }
  if (method === "textDocument/implementation") {
    sendRaw({ id, result: [] });
    return;
  }
  if (method === "textDocument/prepareCallHierarchy") {
    sendRaw({ id, result: [] });
    return;
  }
  if (method === "textDocument/documentSymbol") {
    const text = openDocs.get(params.textDocument.uri) || "";
    if (params.textDocument.uri.endsWith("ManyDiagnostics.java")) {
      const many = Array.from({ length: 120 }, (_, i) => ({
        name: "sym_" + String(i).padStart(3, "0"),
        kind: 8,
        range: { start: { line: i, character: 0 }, end: { line: i, character: 4 } },
        selectionRange: { start: { line: i, character: 0 }, end: { line: i, character: 4 } },
      }));
      sendRaw({ id, result: many });
      return;
    }
    sendRaw({ id, result: parseSymbolsForJava(params.textDocument.uri, text) });
    return;
  }
  if (method === "textDocument/definition") {
    const uri = params.textDocument.uri;
    const text = openDocs.get(uri) || "";
    const line = (text.split(/\r?\n/)[params.position.line] || "");
    // DecoyService.convertUser is an unrelated method and must NOT resolve to BaseService!
    if (uri.endsWith("DecoyService.java")) {
      sendRaw({
        id,
        result: [{ uri, range: { start: { line: 2, character: 14 }, end: { line: 2, character: 25 } } }],
      });
      return;
    }
    if (line.includes("convertUser")) {
      const baseUri = uri.replace(/(?:FeignCaller|LocalCaller)\.java$/, "BaseService.java");
      sendRaw({
        id,
        result: [{ uri: baseUri, range: { start: { line: 2, character: 25 }, end: { line: 2, character: 36 } } }],
      });
      return;
    }
    sendRaw({ id, result: [] });
    return;
  }
  if (method === "textDocument/hover") {
    sendRaw({ id, result: { contents: { kind: "plaintext", value: "hover-ok" } } });
    return;
  }
  if (method === "shutdown") {
    sendRaw({ id, result: null });
    return;
  }
  if (method === "exit") process.exit(0);
}
process.stdin.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const sep = pending.indexOf("\r\n\r\n");
    if (sep < 0) return;
    const len = Number(pending.subarray(0, sep).toString().split(":")[1]);
    const end = sep + 4 + len;
    if (pending.length < end) return;
    const body = pending.subarray(sep + 4, end).toString("utf8");
    pending = pending.subarray(end);
    handle(JSON.parse(body));
  }
});
`;

test("incomplete Java workspace recovers compiler-verified references/callers/callees, degrades goToTypeDefinition, paginates offsets, and keeps warm server alive", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-recovery-")));
  const script = join(root, "server.cjs");
  const pkgDir = join(root, "mod-auth/src/main/java/com/acme/auth");
  await mkdir(pkgDir, { recursive: true });

  const baseFile = join(pkgDir, "BaseService.java");
  const feignFile = join(pkgDir, "FeignCaller.java");
  const localFile = join(pkgDir, "LocalCaller.java");
  const decoyFile = join(pkgDir, "DecoyService.java");
  const manyFile = join(pkgDir, "ManyDiagnostics.java");

  await Promise.all([
    writeFile(script, javaIncompleteFixtureServer, "utf8"),
    writeFile(
      baseFile,
      [
        "package com.acme.auth;",
        "public abstract class BaseService {",
        "  protected DomainAccount convertUser(ExternalUser user, String name) {",
        "    return null;",
        "  }",
        "}",
      ].join("\n"),
      "utf8",
    ),
    writeFile(
      feignFile,
      [
        "package com.acme.auth;",
        "public class FeignCaller extends BaseService {",
        "  public DomainAccount loadByFeign(ExternalUser user, String name) {",
        "    // comment mentioning convertUser must be ignored",
        "    return this.convertUser(user, name);",
        "  }",
        "}",
      ].join("\n"),
      "utf8",
    ),
    writeFile(
      localFile,
      [
        "package com.acme.auth;",
        "public class LocalCaller extends BaseService {",
        "  public DomainAccount loadByLocal(ExternalUser user, String name) {",
        "    return convertUser(user, name);",
        "  }",
        "}",
      ].join("\n"),
      "utf8",
    ),
    writeFile(
      decoyFile,
      [
        "package com.acme.auth;",
        "public class DecoyService {",
        "  public void convertUser(String unrelated) {}",
        "  public void run() { convertUser(\"x\"); }",
        "}",
      ].join("\n"),
      "utf8",
    ),
    writeFile(manyFile, "package com.acme.auth;\npublic class ManyDiagnostics {}\n", "utf8"),
  ]);

  let serverStarts = 0;
  const manager = createLspManager(
    [
      {
        id: "jdtls",
        command: process.execPath,
        args: [script],
        extensions: { ".java": "java" },
        waitForJava: true,
        allowUnversionedPushDiagnostics: true,
        reuse: true,
        prepare: async () => ({
          cwd: root,
          args: [script],
          workspaceIncomplete: true,
          cleanup: async () => {},
        }),
      },
    ],
    undefined,
    () => false,
    () => {
      serverStarts++;
      return () => {};
    },
  );
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  // 1. Reverse-definition recovery finds declaration + 2 verified callers, excluding DecoyService!
  const refs = await manager.query({
    workspaceRoot: root,
    filePath: baseFile,
    operation: "findReferences",
    position: { line: 2, character: 26 },
    symbolName: "convertUser",
  });
  assert.equal(refs.status, "partial");
  assert.deepEqual(
    refs.locations?.map((l) => `${l.file_path.split("/").pop()}:${l.range?.start.line}`),
    ["BaseService.java:3", "FeignCaller.java:5", "LocalCaller.java:4"],
  );

  const incoming = await manager.query({
    workspaceRoot: root,
    filePath: baseFile,
    operation: "incomingCalls",
    position: { line: 2, character: 26 },
    symbolName: "convertUser",
  });
  assert.deepEqual(
    incoming.locations?.map((l) => `${l.file_path.split("/").pop()}:${l.name}:${l.relation}`),
    [
      "FeignCaller.java:loadByFeign(ExternalUser):caller",
      "LocalCaller.java:loadByLocal(ExternalUser):caller",
    ],
  );

  const outgoing = await manager.query({
    workspaceRoot: root,
    filePath: feignFile,
    operation: "outgoingCalls",
    position: { line: 2, character: 23 },
  });
  assert.deepEqual(
    outgoing.locations?.map((l) => `${l.file_path.split("/").pop()}:${l.name}:${l.relation}`),
    ["BaseService.java:convertUser:callee"],
  );

  // 2. LSP4J omitted-null frame (line 0) and JDT -32603 server_error (line 4) both degrade cleanly without killing server
  const omittedNullTypeDef = await manager.query({
    workspaceRoot: root,
    filePath: feignFile,
    operation: "goToTypeDefinition",
    position: { line: 0, character: 8 },
  });
  assert.equal(omittedNullTypeDef.status, "partial");
  assert.deepEqual(omittedNullTypeDef.locations, []);

  const unresolvedTypeDef = await manager.query({
    workspaceRoot: root,
    filePath: feignFile,
    operation: "goToTypeDefinition",
    position: { line: 4, character: 28 },
  });
  assert.equal(unresolvedTypeDef.status, "partial");
  assert.deepEqual(unresolvedTypeDef.reasons, ["workspace_incomplete"]);

  // 3. Batch isolates server_error on sub-item and preserves warm server connection
  const batchOutcomes = await manager.queryBatch!({
    workspaceRoot: root,
    filePath: feignFile,
    items: [
      { operation: "hover", position: { line: 4, character: 16 } },
      { operation: "goToTypeDefinition", position: { line: 4, character: 28 } },
    ],
  });
  assert.equal(batchOutcomes[0]?.ok, true);
  assert.equal(batchOutcomes[1]?.ok, true);
  assert.equal(serverStarts, 1, "warm server connection must stay alive across non-fatal errors");

  // 4. Pagination via offset on documentSymbol (120 items) and diagnostics (65 items)
  const symPage1 = await manager.query({
    workspaceRoot: root,
    filePath: manyFile,
    operation: "documentSymbol",
    position: { line: 0, character: 0 },
  });
  assert.equal(symPage1.locations?.length, 100);
  assert.equal(symPage1.omitted, 20);
  const symPage2 = await manager.query({
    workspaceRoot: root,
    filePath: manyFile,
    operation: "documentSymbol",
    position: { line: 0, character: 0 },
    offset: 100,
  });
  assert.equal(symPage2.locations?.length, 20);
  assert.equal(symPage2.omitted, 0);
  assert.equal(symPage2.locations?.[0]?.name, "sym_100");

  const diagPage1 = await manager.query({
    workspaceRoot: root,
    filePath: manyFile,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(diagPage1.diagnostics?.length, 50);
  assert.equal(diagPage1.omitted, 15);
  const diagPage2 = await manager.query({
    workspaceRoot: root,
    filePath: manyFile,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
    offset: 50,
  });
  assert.equal(diagPage2.diagnostics?.length, 15);
  assert.equal(diagPage2.omitted, 0);
  assert.equal(diagPage2.diagnostics?.[0]?.code, "1050");

  // 5. Live post-settlement shell invalidation retries once seamlessly when target file is unchanged
  let policyReads = 0;
  let firedShell = false;
  const live = createLiveLsp(async () => {
    policyReads++;
    if (!firedShell && policyReads === 3) {
      firedShell = true;
      manager.invalidate(root, "shell");
    }
    return { revision: "r1", load: async () => ({ ...manager, extensionsFor: () => [".java"] }) };
  });
  await live.refresh();
  const liveHover = await live.query({
    workspaceRoot: root,
    filePath: feignFile,
    operation: "hover",
    position: { line: 4, character: 16 },
  });
  assert.equal(firedShell, true);
  assert.equal(liveHover.hover?.text, "hover-ok");
});
