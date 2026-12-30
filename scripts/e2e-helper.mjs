// 产品链路真机自检：公开 runtime -> broker -> 独立 Helper -> xa11y UIA/AX。
// 默认不读取桌面，仅显式启用后读取本次新建的测试窗口。
import { launchDesktopFixture, resolveFixtureElectron } from "../src/testing/desktop-fixture.js";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BROKER_CAPABILITY_ENV,
  BROKER_GENERATION_ENV,
  callBrokerMethod,
  createHelperBootstrapCredentials,
  mintBrokerSocketPath,
  parseHelperBootstrapRequest,
  probeHelperHealth,
} from "../src/broker/broker.js";
import {
  HELPER_ADDON_ENV,
  HELPER_CONTROL_PROTOCOL,
} from "../src/contracts/broker-helper-constants.js";
import { findOfficialCuaFrameContentPair } from "../src/contracts/frame-contract.js";
import { createComputerUseRuntime } from "../index.js";
import { percentiles } from "./observation-metrics.mjs";

const enabled = process.env.LCODE_CUA_HELPER_E2E === "1";
if (!enabled) {
  console.log("e2e-helper: skipped (set LCODE_CUA_HELPER_E2E=1 and LCODE_CUA_TEST_ELECTRON)");
  process.exit(0);
}
resolveFixtureElectron();

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const helperEntry = resolve(packageRoot, "helper-entry.js");
const addonLoader = resolve(packageRoot, "xa11y-native-loader.js");
const socketPath = mintBrokerSocketPath();
const capability = randomBytes(32).toString("base64url");
const generation = 1;
const helperEnv = { ...process.env, [HELPER_ADDON_ENV]: addonLoader };
delete helperEnv.LCODE_CUA_PLUGIN_AUTHORITY;
delete helperEnv[BROKER_CAPABILITY_ENV];
delete helperEnv[BROKER_GENERATION_ENV];
const child = fork(helperEntry, ["--socket", socketPath, "--parent-pid", String(process.pid)], {
  env: helperEnv,
  silent: true,
});
let helperDiagnostics = "";
child.stderr?.on("data", (chunk) => {
  helperDiagnostics = `${helperDiagnostics}${chunk.toString("utf8")}`.slice(-8192);
});

function waitForReady(timeoutMs = 15_000) {
  return new Promise((resolveReady, rejectReady) => {
    let bootstrapped = false;
    const timer = setTimeout(
      () => rejectReady(new Error("Helper did not report ready before the deadline.")),
      timeoutMs,
    );
    const cleanup = () => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    const onMessage = (message) => {
      if (message?.protocol !== HELPER_CONTROL_PROTOCOL) return;
      if (message.type === "bootstrap_request") {
        const request = parseHelperBootstrapRequest(message);
        if (bootstrapped || !request || request.pid !== child.pid) {
          cleanup();
          rejectReady(new Error("Helper returned an invalid credential bootstrap challenge."));
          return;
        }
        bootstrapped = true;
        try {
          child.send(
            createHelperBootstrapCredentials({
              pid: request.pid,
              nonce: request.nonce,
              capability,
              generation,
            }),
            (error) => {
              if (!error) return;
              cleanup();
              rejectReady(error);
            },
          );
        } catch (error) {
          cleanup();
          rejectReady(error);
        }
        return;
      }
      if (message.type !== "ready") return;
      if (!bootstrapped) {
        cleanup();
        rejectReady(new Error("Helper reported ready before credential bootstrap."));
        return;
      }
      cleanup();
      resolveReady();
    };
    const onError = (error) => {
      cleanup();
      rejectReady(error);
    };
    const onExit = (code, signal) => {
      cleanup();
      rejectReady(
        new Error(
          `Helper exited before ready (code=${String(code)}, signal=${String(signal)}). ${helperDiagnostics}`,
        ),
      );
    };
    child.on("message", onMessage);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

const ready = waitForReady();

function waitForExit(timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      rejectExit(new Error("Helper did not exit before the deadline."));
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolveExit();
    };
    child.once("exit", onExit);
  });
}

const context = {
  workspaceKey: "e2e-helper-workspace",
  sessionId: "e2e-helper-session",
  runtimeScope: "main",
};
const runtime = createComputerUseRuntime({
  brokerSocketPath: socketPath,
  brokerCapability: capability,
  brokerGeneration: generation,
});

let fixture;
try {
  await ready;
  const health = await probeHelperHealth(socketPath, { capability, generation, timeoutMs: 5000 });
  assert.equal(health.pid, child.pid);
  assert.ok(health.features.includes("safeInput"));
  assert.ok(health.features.includes("turnTakeover"));
  fixture = await launchDesktopFixture();
  const { pid, title } = fixture;
  const rows = await runtime.execute({
    toolName: "list_windows",
    arguments: { app_ref: { pid } },
    context,
  });
  assert.equal(Array.isArray(rows.structuredContent), true);
  const matches = rows.structuredContent.filter((row) => row.title === title);
  assert.equal(matches.length, 1);
  const window_id = matches[0].window_id;
  assert.ok(
    Number.isSafeInteger(window_id) || (window_id === null && rows.structuredContent.length === 1),
  );
  const state = await runtime.execute({
    toolName: "get_app_state",
    arguments: {
      app_ref: { pid, ...(window_id === null ? {} : { window_id }) },
      include_screenshot: true,
      disable_diffing: true,
    },
    context,
  });
  assert.equal(state.structuredContent?.app?.pid, pid);
  assert.equal(state.structuredContent?.window?.title, title);
  assert.equal(state.structuredContent?.window?.window_id, window_id);
  assert.ok(state.structuredContent?.elements?.some((item) => item.name === "Fixture input"));
  const framePair = findOfficialCuaFrameContentPair(state.content);
  assert.ok(framePair, "Missing fixture screenshot");
  const frameRef = JSON.parse(framePair.imageRef.text);
  const png = Buffer.from(framePair.image.data, "base64");
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  console.log(
    `e2e-helper: fixture tree + screenshot ok (${frameRef.width}x${frameRef.height}, ${state.structuredContent.elements.length} elements)`,
  );

  if (process.env.LCODE_CUA_BENCHMARK === "1") {
    const samples = 20;
    const treeMs = [];
    const captureMs = [];
    const pngBytes = [];
    for (let i = 0; i < samples; i++) {
      for (const include_screenshot of [false, true]) {
        const start = performance.now();
        const sample = await runtime.execute({
          toolName: "get_app_state",
          arguments: {
            app_ref: { pid, ...(window_id === null ? {} : { window_id }) },
            include_screenshot,
          },
          context,
        });
        const elapsed = performance.now() - start;
        assert.equal(sample.structuredContent?.app?.pid, pid);
        assert.equal(sample.structuredContent?.window?.title, title);
        assert.equal(sample.structuredContent?.window?.window_id, window_id);
        if (include_screenshot) {
          const pair = findOfficialCuaFrameContentPair(sample.content);
          assert.ok(pair, "Missing benchmark screenshot");
          captureMs.push(elapsed);
          pngBytes.push(Buffer.byteLength(pair.image.data, "base64"));
        } else {
          assert.ok(!sample.content.some(({ type }) => type === "image"));
          treeMs.push(elapsed);
        }
      }
    }
    console.log(
      "e2e-helper:",
      JSON.stringify({
        mode: "native",
        platform: process.platform,
        samples,
        treeMs: percentiles(treeMs),
        treeWithScreenshotMs: percentiles(captureMs),
        pngBytes: percentiles(pngBytes),
      }),
    );
  }

  await runtime.closeSession(context);
  await callBrokerMethod({
    socketPath,
    capability,
    generation,
    method: "shutdown",
    params: {},
  });
  await waitForExit();
  console.log("e2e-helper: closeSession + shutdown ok");
  console.log("e2e-helper: PASS");
} finally {
  try {
    await Promise.all([runtime.dispose(), fixture?.close()]);
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      if (child.connected)
        child.send({ protocol: HELPER_CONTROL_PROTOCOL, type: "shutdown" }, () => {});
      try {
        await waitForExit(3000);
      } catch {
        child.kill();
        await waitForExit(3000);
      }
    }
  }
}
