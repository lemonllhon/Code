import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, parse, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { dartServer, probeDartServer } from "./dart.js";
import { createLspManager } from "./index.js";
import { createLiveUserLsp, inspectUserLsp, loadUserLsp } from "./public.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const windows = process.platform === "win32";
const executable = windows ? "dart.exe" : "dart";

async function file(path: string, content: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { mode: 0o755 });
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode dart sdk ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sdk = join(root, "standalone dart");
  const flutter = join(root, "flutter");
  const cached = join(flutter, "bin", "cache", "dart-sdk");
  const project = join(root, "app");
  await file(join(project, "lib", "main.dart"), "int count = 1;");
  return { root, project, sdk, flutter, cached };
}

async function fakeSdk(sdk: string, snapshot = "analysis_server.dart.snapshot") {
  const command = join(sdk, "bin", executable);
  // Copy only the native header so the discovery fixture cannot run.
  const node = await open(process.execPath);
  try {
    await file(command, (await node.read(Buffer.alloc(4))).buffer);
  } finally {
    await node.close();
  }
  await file(join(sdk, "bin", "snapshots", snapshot), "analyzer");
  return command;
}

test("Dart uses the local SDK before Flutter cache and PATH without invoking a wrapper", async (t) => {
  const { sdk, flutter, cached } = await fixture(t);
  const direct = await fakeSdk(sdk);
  const embedded = await fakeSdk(cached, "analysis_server_aot.dart.snapshot");
  const bin = join(flutter, "bin");
  await file(join(bin, windows ? "dart.bat" : "dart"), "#!/bin/sh\nexit 1");
  const server = await dartServer({ DART_SDK: sdk, FLUTTER_ROOT: flutter, PATH: bin });
  assert.ok(server);
  assert.equal(server.id, "dart");
  assert.equal(server.command, direct);
  assert.deepEqual(server.args, ["language-server", "--protocol=lsp"]);
  assert.deepEqual(server.extensions, { ".dart": "dart" });
  assert.equal(server.heavy, true);
  assert.equal(server.reuse, supportsRecursiveWatch());
  assert.equal(server.watchMode, supportsRecursiveWatch() ? "invalidate" : undefined);
  assert.equal(server.environment?.DART_SUPPRESS_ANALYTICS, "true");
  assert.equal(server.environment?.FLUTTER_SUPPRESS_ANALYTICS, "true");
  assert.equal((await dartServer({ FLUTTER_ROOT: flutter }))?.command, embedded);
  assert.equal((await dartServer({ PATH: bin }))?.command, embedded);
  assert.equal((await dartServer({ PATH: dirname(direct) }))?.command, direct);
  if (windows) {
    assert.equal((await dartServer({ Dart_Sdk: sdk }))?.command, direct);
    assert.equal((await dartServer({ Path: bin }))?.command, embedded);
  }
});

test("Dart rejects missing, relative, wrapper and incomplete SDKs and keeps looking", async (t) => {
  const { sdk, flutter, cached } = await fixture(t);
  assert.equal(await dartServer({}), undefined);
  const direct = await fakeSdk(sdk);
  const embedded = await fakeSdk(cached);
  const fromCwd = (path: string) =>
    windows ? path.slice(parse(path).root.length - 1) : relative(process.cwd(), path);
  assert.equal(
    await dartServer({
      DART_SDK: fromCwd(sdk),
      FLUTTER_ROOT: fromCwd(flutter),
      PATH: ["", ".", fromCwd(dirname(direct)), fromCwd(join(flutter, "bin"))].join(delimiter),
    }),
    undefined,
  );
  if (!windows) {
    await chmod(direct, 0o644);
    assert.equal(await dartServer({ DART_SDK: sdk }), undefined);
    await chmod(direct, 0o755);
  }
  await file(direct, "#!/bin/sh\nexit 1");
  assert.equal(await dartServer({ DART_SDK: sdk }), undefined);
  assert.equal((await dartServer({ DART_SDK: sdk, FLUTTER_ROOT: flutter }))?.command, embedded);
  await fakeSdk(sdk);
  await rm(join(sdk, "bin", "snapshots"), { recursive: true });
  assert.equal(await dartServer({ PATH: dirname(direct) }), undefined);
});

test("Dart follows exact user trust, automatic switches, reload and explicit replacement", async (t) => {
  const { root, sdk, project } = await fixture(t);
  const env = { LCODE_DATA_BASE_DIR: root, DART_SDK: sdk };
  const config = join(root, ".lcode", "cli", "config.json");
  const live = createLiveUserLsp({ env });
  t.after(() => live.close());
  const save = async (changes = {}, lspReloadToken = "initial") => {
    const lsp = { enabled: true, trustedRoots: [project], ...changes };
    await file(config, JSON.stringify({ lsp, lspReloadToken }));
    await live.refresh();
  };
  const status = async (path = project) =>
    (await inspectUserLsp(path, env)).servers.find((s) => s.id === "dart");
  await save();
  const absent = await status();
  assert.equal(absent?.status, "missing");
  assert.equal(absent?.packInstalled, false);
  assert.match(absent?.detail ?? "", /Dart SDK/);
  assert.ok(!live.extensionsFor(project).includes(".dart"));
  await fakeSdk(sdk);
  await save({}, "sdk-added");
  assert.deepEqual(await status(), {
    id: "dart",
    packInstalled: true,
    sdkSource: "system",
    switchedOff: false,
    status: "available",
  });
  assert.ok(live.extensionsFor(project).includes(".dart"));
  const nested = join(project, "lib");
  assert.equal((await status(nested))?.status, "untrusted");
  assert.deepEqual(live.extensionsFor(nested), []);
  await assert.rejects(
    live.query({
      workspaceRoot: nested,
      operation: "hover",
      filePath: "main.dart",
      position: { line: 0, character: 4 },
    }),
    { code: "permission_denied" },
  );
  await save({ disabledServers: ["dart"] });
  assert.deepEqual(await status(), {
    id: "dart",
    packInstalled: true,
    sdkSource: "system",
    switchedOff: true,
    status: "disabled",
  });
  assert.ok(!live.extensionsFor(project).includes(".dart"));
  await save({ enabled: false });
  assert.equal((await status())?.status, "disabled");
  assert.equal(await loadUserLsp({ env }), undefined);
  await save({ servers: [] });
  assert.equal(await status(), undefined);
  assert.equal(await loadUserLsp({ env }), undefined);
});

test("Dart probes FVM, Scoop and managed LCode SDK fallback and extracts valid SDK version", async (t) => {
  const { root, sdk } = await fixture(t);
  const home = join(root, "home");
  const packs = join(root, ".lcode", "language-servers");
  const managedSdk = join(packs, "dart", "dart");
  const fvmSdk = join(home, "fvm", "default", "bin", "cache", "dart-sdk");
  const managedCmd = await fakeSdk(managedSdk);
  await file(join(managedSdk, "version"), "3.14.3\n");

  const fromManaged = await probeDartServer(packs, {});
  assert.equal(fromManaged.server?.command, managedCmd);
  assert.deepEqual(fromManaged.status, {
    id: "dart",
    packInstalled: true,
    sdkVersion: "3.14.3",
    sdkSource: "managed",
  });

  const fvmCmd = await fakeSdk(fvmSdk);
  await file(join(fvmSdk, "version"), "9".repeat(70));
  const fromFvm = await probeDartServer(packs, { USERPROFILE: home, HOME: home });
  assert.equal(fromFvm.server?.command, fvmCmd);
  assert.deepEqual(fromFvm.status, { id: "dart", packInstalled: true, sdkSource: "system" });

  const explicitCmd = await fakeSdk(sdk);
  await file(join(sdk, "version"), "3.15.0-stable");
  const fromExplicit = await probeDartServer(packs, {
    DART_SDK: sdk,
    USERPROFILE: home,
    HOME: home,
  });
  assert.equal(fromExplicit.server?.command, explicitCmd);
  assert.equal(fromExplicit.status.sdkVersion, "3.15.0-stable");
  assert.equal(fromExplicit.status.sdkSource, "system");
});

const analyzer = String.raw`
const assert = require("node:assert/strict");
let input = Buffer.alloc(0), document, configured = false, hover;
function send(message) {
  const body = JSON.stringify({jsonrpc:"2.0", ...message});
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
function handle({id, method, params, result}) {
  if (method === "initialize") {
    assert.equal(params.capabilities.workspace.configuration, true);
    assert.equal(process.env.DART_SUPPRESS_ANALYTICS, "true");
    send({id, result:{capabilities:{textDocumentSync:2, hoverProvider:true}}});
  } else if (method === "initialized") {
    send({id:"dart-config", method:"workspace/configuration", params:{items:[{section:"dart"},{section:"unknown"}]}});
  } else if (id === "dart-config") {
    assert.deepEqual(result, [{}, null]);
    configured = true;
  } else if (method === "textDocument/didOpen") {
    document = params.textDocument;
    assert.equal(document.languageId, "dart");
  } else if (method === "textDocument/hover") hover = id;
  else if (method === "shutdown") send({id, result:null});
  else if (method === "exit") process.exit(0);
  if (configured && document && !document.ready) {
    const {uri, version} = document;
    send({method:"textDocument/publishDiagnostics", params:{uri, version, diagnostics:[]}});
    document.ready = true;
  }
  if (document?.ready && hover) {
    send({id:hover, result:{contents:"int count"}});
    hover = undefined;
  }
}
process.stdin.on("data", chunk => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const split = input.indexOf("\r\n\r\n");
    if (split < 0) return;
    const end = split + 4 + Number(input.subarray(0,split).toString().split(":")[1]);
    if (input.length < end) return;
    handle(JSON.parse(input.subarray(split+4,end)));
    input = input.subarray(end);
  }
});`;

test("Dart answers workspace/configuration while semantic and diagnostic queries await analysis", async (t) => {
  const { project, sdk } = await fixture(t);
  await fakeSdk(sdk);
  const server = await dartServer({ DART_SDK: sdk });
  assert.ok(server);
  const manager = createLspManager([
    { ...server, command: process.execPath, args: ["-e", analyzer] },
  ]);
  // node:test 的 t.after 按注册顺序执行，必须在 fixture 的 rm(root) 之前关闭复用中的语言服务与目录监视器。
  try {
    const source = {
      workspaceRoot: project,
      filePath: join(project, "lib", "main.dart"),
      position: { line: 0, character: 4 },
    };
    const hover = await manager.query({ ...source, operation: "hover" });
    assert.equal(hover.hover?.text, "int count");
    const report = await manager.query({ ...source, operation: "diagnostics" });
    assert.deepEqual(report.diagnostics, []);
  } finally {
    await manager.close();
  }
});
