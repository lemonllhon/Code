import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { promisify } from "node:util";
import { desktopRoot, loadSource } from "./main-runtime-test-fixture.mjs";

test("Agent/Host diagnostics and macOS helper regressions run in the release gate", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      "--test",
      "--test-reporter=tap",
      resolve(desktopRoot, "src/main/telemetry/hostLogRelay.test.ts"),
      resolve(desktopRoot, "src/main/telemetry/hostFatalErrorDiagnostic.test.ts"),
      resolve(desktopRoot, "src/main/updates/macUpdateInstall.test.ts"),
      resolve(desktopRoot, "src/main/lifecycle/bundledRuntimeDiagnostic.test.ts"),
    ],
    {
      cwd: resolve(desktopRoot, "../.."),
      // 原因：并行执行 typecheck / test:release 时冷启动 tsx 编译 4 个测试文件可能略超 15s（实测曾达 15116ms），放宽至 45s 避免重负载假阴性。
      timeout: 45_000,
      // 独立 runner 不能继承外层 Node 测试 worker 标记，否则 --test 会被跳过。
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
  assert.match(stdout, /# pass 30\b/u);
});

function childFixture(pid = 42) {
  return Object.assign(new EventEmitter(), {
    pid,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
}

function recorder() {
  const entries = [];
  const logger = Object.fromEntries(
    ["info", "warn", "error"].map((level) => [level, (...args) => entries.push({ level, args })]),
  );
  return { entries, logger };
}

test("child diagnostics retain late pipe output, FatalError identity and idempotent stream finalization", async (t) => {
  const { bindHostProcessDiagnostics } = await loadSource(
    t,
    "src/main/telemetry/hostProcessDiagnostics.ts",
  );
  const child = childFixture();
  const { entries, logger } = recorder();
  const relay = bindHostProcessDiagnostics(child, "fixture", "host-generation-1", logger);
  relay.onStructuredLog({ level: "info", source: "host", message: "ready" });
  child.stderr.write(Buffer.from("native before exit\n"));
  child.emit(
    "error",
    "FatalError",
    "fixture-native-location",
    JSON.stringify({
      header: { processId: 42 },
      javascriptHeap: { usedMemory: 100 },
      nativeStack: [{ pc: "0x1", symbol: "fixture-frame" }],
      environmentVariables: { API_KEY: "fixture-secret" },
    }),
  );
  child.stderr.write(Buffer.from("unterminated before exit"));
  child.pid = undefined;
  child.emit("exit", 5);
  child.stderr.write(Buffer.from("late pipe tail"));
  assert.ok(
    entries.some((entry) => entry.args[1] === "late pipe tail"),
    "late data cannot depend on a missing pipe end event",
  );
  child.stderr.end();
  await new Promise((resolve) => child.stderr.once("close", resolve));
  const native = entries.filter((entry) => String(entry.args[0]).includes("host-stderr"));
  assert.deepEqual(
    native.map((entry) => entry.args[1]),
    ["native before exit", "unterminated before exit", "late pipe tail"],
  );
  assert.ok(native.every((entry) => entry.args[2].hostId === "host-generation-1"));
  assert.ok(native.every((entry) => entry.args[2].pid === 42));
  const fatal = entries.find((entry) => String(entry.args[0]).includes("host-fatal-error"));
  assert.equal(fatal.level, "error");
  assert.equal(fatal.args[1].hostId, "host-generation-1");
  assert.equal(fatal.args[1].pid, 42);
  assert.ok(!Number.isNaN(Date.parse(fatal.args[1].observedAt)));
  assert.equal(fatal.args[1].location, "fixture-native-location");
  assert.equal(fatal.args[1].reportStatus, "parsed");
  assert.ok(!JSON.stringify(entries).includes("fixture-secret"));
});

test("diagnostic sink exceptions never stop sibling exit cleanup and child identities remain isolated", async (t) => {
  const { bindHostProcessDiagnostics } = await loadSource(
    t,
    "src/main/telemetry/hostProcessDiagnostics.ts",
  );
  const oldChild = childFixture(41);
  const newChild = childFixture(42);
  const { entries, logger } = recorder();
  bindHostProcessDiagnostics(oldChild, "fixture", "old-host", logger);
  bindHostProcessDiagnostics(newChild, "fixture", "new-host", logger);
  oldChild.emit("error", "FatalError", "old-location", "{}");
  newChild.emit("error", "FatalError", "new-location", "{}");
  assert.deepEqual(
    entries.map((entry) => entry.args[1].hostId),
    ["old-host", "new-host"],
  );

  const failingChild = childFixture();
  const fail = () => {
    throw Error("fixture sink failure");
  };
  bindHostProcessDiagnostics(failingChild, "fixture", "failing-host", {
    info: fail,
    warn: fail,
    error: fail,
  });
  let cleaned = false;
  failingChild.on("exit", () => {
    cleaned = true;
  });
  assert.doesNotThrow(() => {
    failingChild.stderr.write(Buffer.from("native tail"));
    failingChild.emit("error", "FatalError", "fixture", "broken report");
    failingChild.emit("exit", 5);
  });
  assert.equal(cleaned, true);
});

test("production spawn requests pipes and wires structured logs, raw stderr and FatalError before cleanup", async (t) => {
  const stubs = {
    electron: `
      import {EventEmitter} from 'node:events';
      import {PassThrough} from 'node:stream';
      export const spawned=[];
      export const app={},BrowserWindow={},clipboard={},screen={};
      // 输入自检引入了 dialog。普通 Host 启动只加载模块，不应在用户确认前弹窗。
      export const dialog={showMessageBox(){throw new Error("Unexpected input test on Host startup")}};
      export class MessageChannelMain {port1={};port2={}}
      export const utilityProcess={fork(modulePath,args,options){
        const child=Object.assign(new EventEmitter(),{pid:42,postMessage(){},
          stdout:options.stdio==='pipe'?new PassThrough():null,
          stderr:options.stdio==='pipe'?new PassThrough():null});
        spawned.push({modulePath,args,options,child});return child;
      }};
    `,
    "../telemetry/desktopResourceTelemetry.js": "export const ingestToolExecResource=()=>{};",
    "../telemetry/processResourceMcpTelemetrySource.js":
      "export const ingestMcpResourceSamples=()=>{};",
    "./databaseStartupRelay.js":
      "export const bindDatabaseStartupRelay=()=>({startupId:'fixture',receive(){}});",
    "../telemetry/desktopLaunchMarks.js": "export const getMainLaunchPartialMarks=()=>({});",
    "../telemetry/desktopNetworkTelemetry.js": "export const ingestHostNetworkObservations=()=>{};",
    "./desktopRuntimeEnv.js":
      "export const hostModulePath='fixture.mjs',buildHostProcessEnv=env=>env,resolveBundledGlmBinaryPath=()=>undefined;",
    "../telemetry/e2eCoverage.js": "export const buildHostE2ECoverageEnv=()=>({});",
    "../ipc/exportLogs.js": "export const createFeedbackLogArchiveFromExportLogs=async()=>({});",
    "../telemetry/processResourceCliSource.js": "export const ingestCliResourceSample=()=>{};",
    "../telemetry/processResourceSelfHeapSource.js":
      "export const ingestHostSelfResourceSample=()=>{};",
    "../telemetry/resourceManagerHostSampling.js":
      "export const resolveHostResourceUsageResult=()=>({});",
    "../windows/resourceManagerWindow.js":
      "export const registerHostAgentProcess=()=>{},registerHostProcess=()=>{},unregisterHostAgentProcess=()=>{},unregisterHostProcess=()=>{};",
  };
  const { spawnHostProcess, testElectron } = await loadSource(
    t,
    "src/main/lifecycle/desktopHostProcess.ts",
    stubs,
  );
  const { HostMessageTypes, HostResponseTypes } = await loadSource(t, "../shared/src/index.ts");
  const { entries, logger } = recorder();
  const map = new Map();
  const running = new Map();
  const win = Object.assign(new EventEmitter(), {
    id: 1,
    webContents: { id: 7, postMessage() {} },
  });
  const child = spawnHostProcess(
    win,
    "fixture",
    {
      type: HostMessageTypes.InitLocal,
      lcodeBuiltinProviderConfigFilePath: "fixture.json",
    },
    {
      logger,
      hostProcessLocalEnv: {},
      windowHostProcessMap: map,
      hostRunningTaskCountMap: running,
      broadcastHub: { register() {}, unregister() {} },
    },
  );
  map.set(7, child);
  running.set(child, 1);
  assert.equal(testElectron.spawned[0].options.stdio, "pipe");
  child.emit("message", {
    type: HostResponseTypes.Log,
    level: "info",
    source: "host",
    message: "ready",
  });
  child.stderr.write(Buffer.from("FATAL ERROR: production fixture\n"));
  child.emit(
    "error",
    "FatalError",
    "fixture-location",
    JSON.stringify({ header: { processId: 42 } }),
  );
  child.emit("exit", 5);
  assert.ok(entries.some((entry) => entry.args[1] === "FATAL ERROR: production fixture"));
  const fatal = entries.find((entry) => String(entry.args[0]).includes("host-fatal-error"));
  assert.equal(fatal.args[1].pid, 42);
  assert.ok(fatal.args[1].hostId);
  assert.equal(map.size, 0);
  assert.equal(running.size, 0);
});
