import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLspManager } from "./index.js";
import { resolveServerProjectRoot } from "./project-root.js";
import type { InstalledLspServer } from "./server.js";

const javaMockServer = String.raw`
const fs = require("node:fs");
const path = require("node:path");
let pending = Buffer.alloc(0);
let openDoc = null;
const mode = process.env.MOCK_JAVA_MODE || "healthy";

function record(line) {
  fs.appendFileSync(path.join(process.cwd(), "events.log"), line + "\n");
}
function send(payload) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...payload });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method) record(method);
  if (method === "initialize") {
    send({
      id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          documentSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (method === "initialized") {
    send({ method: "language/status", params: { type: "Starting", message: "Init..." } });
    setTimeout(() => {
      record("status-emitted:" + mode);
      if (mode === "project-warning") {
        send({ method: "language/status", params: { type: "ProjectStatus", message: "WARNING" } });
        send({ method: "language/status", params: { type: "ServiceReady", message: "ServiceReady" } });
      } else if (mode === "status-error") {
        send({ method: "language/status", params: { type: "Error", message: "Import failed" } });
      } else {
        send({ method: "language/status", params: { type: "ProjectStatus", message: "OK" } });
        send({ method: "language/status", params: { type: "ServiceReady", message: "ServiceReady" } });
      }
    }, 60);
    return;
  }
  if (method === "textDocument/didOpen") {
    openDoc = params.textDocument;
    const isNonProject = mode === "non-project" || openDoc.uri.includes("Stray.java");
    const diagnostics = isNonProject
      ? [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
            severity: 2,
            code: "16",
            source: "Java",
            message: "Stray.java is a non-project file, only syntax errors are reported",
          },
        ]
      : [];
    send({
      method: "textDocument/publishDiagnostics",
      params: { uri: openDoc.uri, diagnostics },
    });
    return;
  }
  if (method === "textDocument/didClose") {
    openDoc = null;
    return;
  }
  if (method === "textDocument/definition" || method === "textDocument/references") {
    send({ id, result: [] });
    return;
  }
  if (method === "textDocument/documentSymbol") {
    send({
      id,
      result: [
        {
          name: "DemoService",
          kind: 5,
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 20 } },
          selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 17 } },
        },
      ],
    });
    return;
  }
  if (method === "shutdown") {
    send({ id, result: null });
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

test("projectRootMode java resolves outermost Maven aggregator pom.xml within trusted workspace root", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-java-root-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const serviceRoot = join(root, "services", "demo-cloud");
  const subModule = join(serviceRoot, "packages", "auth-starter");
  const javaDir = join(subModule, "src", "main", "java", "demo");
  await mkdir(javaDir, { recursive: true });
  const javaFile = join(javaDir, "ActIdUserService.java");
  await Promise.all([
    writeFile(join(serviceRoot, "pom.xml"), "<project><modules><module>packages</module></modules></project>"),
    writeFile(join(serviceRoot, "packages", "pom.xml"), "<project />"),
    writeFile(join(subModule, "pom.xml"), "<project />"),
    writeFile(javaFile, "package demo; public class ActIdUserService {}"),
  ]);

  const server: InstalledLspServer = {
    id: "jdtls",
    command: process.execPath,
    args: [],
    extensions: { ".java": "java" },
    projectRootMode: "java",
  };
  const resolvedInMonorepo = await resolveServerProjectRoot(root, javaFile, server, undefined, root);
  assert.equal(resolvedInMonorepo, serviceRoot);

  await writeFile(join(root, "pom.xml"), "<project />");
  const resolvedTopAggregator = await resolveServerProjectRoot(
    root,
    javaFile,
    server,
    undefined,
    root,
  );
  assert.equal(resolvedTopAggregator, root);
});

test("waitForJava delays didOpen until ServiceReady and marks non-project or degraded workspaces partial", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-java-ready-")));
  const managers: Array<{ close: () => Promise<void> }> = [];
  t.after(async () => {
    for (const m of managers) await m.close();
    await rm(root, { recursive: true, force: true });
  });
  const serverScript = join(root, "mock-jdtls.cjs");
  const projectFile = join(root, "DemoService.java");
  const strayFile = join(root, "Stray.java");
  await Promise.all([
    writeFile(serverScript, javaMockServer),
    writeFile(projectFile, "class DemoService {}"),
    writeFile(strayFile, "class Stray {}"),
  ]);

  const makeManager = (mode: string) => {
    const m = createLspManager([
      {
        id: "jdtls",
        command: process.execPath,
        args: [serverScript],
        extensions: { ".java": "java" },
        waitForJava: true,
        allowUnversionedPushDiagnostics: true,
        reuse: true,
        environment: { MOCK_JAVA_MODE: mode },
      },
    ]);
    managers.push(m);
    return m;
  };

  // 1. Healthy Maven import: waits for ServiceReady before didOpen; genuine 0-hit returns "empty"
  {
    const manager = makeManager("healthy");
    const def = await manager.query({
      workspaceRoot: root,
      filePath: projectFile,
      operation: "goToDefinition",
      position: { line: 0, character: 6 },
    });
    assert.equal(def.status, "empty");
    assert.equal(def.reasons, undefined);

    const log = (await import("node:fs/promises").then((f) => f.readFile(join(root, "events.log"), "utf8")))
      .trim()
      .split("\n");
    const readyIdx = log.indexOf("status-emitted:healthy");
    const openIdx = log.indexOf("textDocument/didOpen");
    assert.ok(readyIdx >= 0 && openIdx > readyIdx, "didOpen must wait for ServiceReady");

    // Non-project file inside an otherwise healthy workspace MUST degrade both diagnostics and empty goToDefinition to partial + workspace_incomplete!
    const strayDiag = await manager.query({
      workspaceRoot: root,
      filePath: strayFile,
      operation: "diagnostics",
      position: { line: 0, character: 0 },
    });
    assert.equal(strayDiag.status, "partial");
    assert.deepEqual(strayDiag.reasons, ["workspace_incomplete"]);

    const strayDef = await manager.query({
      workspaceRoot: root,
      filePath: strayFile,
      operation: "goToDefinition",
      position: { line: 0, character: 6 },
    });
    assert.equal(strayDef.status, "partial");
    assert.deepEqual(strayDef.reasons, ["workspace_incomplete"]);

    // Purely syntactic single-file documentSymbol on Stray.java remains usable
    const straySym = await manager.query({
      workspaceRoot: root,
      filePath: strayFile,
      operation: "documentSymbol",
      position: { line: 0, character: 0 },
    });
    assert.equal(straySym.status, "ok");
    await manager.close();
  }

  // 2. ProjectStatus WARNING: even empty cross-file / goToDefinition results report workspace_incomplete
  {
    const manager = makeManager("project-warning");
    const refs = await manager.query({
      workspaceRoot: root,
      filePath: projectFile,
      operation: "findReferences",
      position: { line: 0, character: 6 },
    });
    assert.equal(refs.status, "partial");
    assert.deepEqual(refs.reasons, ["workspace_incomplete"]);
    await manager.close();
  }
});
