import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  buildLCodeToolEnvPassthroughEnv,
  desktopAssistantComponentStatusSchema,
  LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY,
  LCODE_CUA_OVERLAY_SOCKET_ENV_KEY,
  LCODE_CUA_OVERLAY_TOKEN_ENV_KEY,
  resetCapturedLCodeCuaOverlayBridgeEnvForTest,
  resolveActiveLCodeCuaOverlayBridgeEnv,
  sanitizeLCodeRuntimeEnv,
} from "@lcode/shared";
import type { DesktopAssistantOverlayEventPayload } from "@lcode/shared/desktop-assistant";
import { probeDesktopAssistantComponent } from "./desktopAssistantComponentProbe.js";
import { createDesktopAssistantOverlayBridge } from "./desktopAssistantOverlayBridge.js";
import { createDesktopAssistantSessionProjection } from "./desktopAssistantSessionProjection.js";

function selfCheckJson(version: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    product: "lcode-dive",
    version,
    protocol: "lcode-dive-bridge",
    protocolVersion: 1,
    hasExecutor: false,
    hasProviders: false,
    hasNativeInput: false,
    hasUpdater: false,
    offlineReady: true,
    ...overrides,
  });
}

test("probeDesktopAssistantComponent prefers newer bundled version over stale managed cache and self-heals corrupted cache", async () => {
  const resourcesPath = "/app/resources";
  const managedInstallDir = "/appdata/components/lcode-dive";
  const exe = process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive";
  const bundledPath = join(resourcesPath, "tools", "lcode-dive", exe);
  const managedPath = join(managedInstallDir, "active", exe);

  // 1. Freshly installed bundled 0.2.0 must override stale 0.1.0 managed cache!
  const bundledWins = await probeDesktopAssistantComponent({
    env: {},
    resourcesPath,
    managedInstallDir,
    checkExecutable: async (p) => p === bundledPath || p === managedPath,
    runSelfCheck: async (p) => ({
      stdout: p === bundledPath ? selfCheckJson("0.2.0") : selfCheckJson("0.1.0"),
    }),
  });
  assert.equal(bundledWins.status.state, "ready");
  assert.equal(bundledWins.binaryPath, bundledPath);
  assert.equal(bundledWins.status.version, "0.2.0");

  // 2. Strictly higher out-of-band managed hotfix (0.3.0 > 0.2.0) still wins.
  const hotfixWins = await probeDesktopAssistantComponent({
    env: {},
    resourcesPath,
    managedInstallDir,
    checkExecutable: async (p) => p === bundledPath || p === managedPath,
    runSelfCheck: async (p) => ({
      stdout: p === bundledPath ? selfCheckJson("0.2.0") : selfCheckJson("0.3.0"),
    }),
  });
  assert.equal(hotfixWins.status.state, "ready");
  assert.equal(hotfixWins.binaryPath, managedPath);
  assert.equal(hotfixWins.status.version, "0.3.0");
  assert.equal(
    desktopAssistantComponentStatusSchema.parse(hotfixWins.status).binarySource,
    "managed",
  );

  // 3. Corrupted managed binary automatically falls back to healthy bundled binary.
  const fallbackWins = await probeDesktopAssistantComponent({
    env: {},
    resourcesPath,
    managedInstallDir,
    checkExecutable: async (p) => p === bundledPath || p === managedPath,
    runSelfCheck: async (p) => {
      if (p === managedPath) throw new Error("corrupt");
      return { stdout: selfCheckJson("0.2.0") };
    },
  });
  assert.equal(fallbackWins.status.state, "ready");
  assert.equal(fallbackWins.binaryPath, bundledPath);
});

test("reinstallation ignores cache timestamps and selects only strictly newer compatible releases", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-dive-probe-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const exe = process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive";
  const bundledPath = join(root, "tools", "lcode-dive", exe);
  const managedPath = join(root, "active", exe);
  for (const path of [bundledPath, managedPath]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "fixture");
  }
  await utimes(bundledPath, 1000, 1000);
  await utimes(managedPath, 2000, 2000);
  const probe = async (bundle: string, managed: string) =>
    probeDesktopAssistantComponent({
      env: {},
      resourcesPath: root,
      managedInstallDir: root,
      runSelfCheck: async (path) => ({ stdout: path === bundledPath ? bundle : managed }),
    });
  const stable = selfCheckJson("0.2.0");
  const prerelease = selfCheckJson("0.2.0-rc.1");
  for (const cache of [
    stable,
    prerelease,
    selfCheckJson("99.0.0junk"),
    selfCheckJson("2.0.0", { hasExecutor: true }),
  ]) {
    const result = await probe(stable, cache);
    assert.equal(result.binaryPath, bundledPath);
    assert.equal(result.status.binarySource, "bundled");
  }
  for (const bundle of [
    prerelease,
    "invalid-json",
    selfCheckJson("9.0.0", { protocolVersion: 99 }),
  ]) {
    const result = await probe(bundle, stable);
    assert.equal(result.binaryPath, managedPath);
    assert.equal(result.status.binarySource, "managed");
  }
  assert.equal((await probe("invalid-json", "invalid-json")).binaryPath, null);
  await rm(bundledPath);
  assert.equal((await probe("", stable)).status.binarySource, "managed");
  assert.equal((await probe("", selfCheckJson("999.invalid"))).status.state, "incompatible");
});

test("desktopAssistantSessionProjection skips V4 subscribe on synthetic draft-local-session and subscribes on real session", async () => {
  const subscribedIds: string[] = [];
  const unsubscribedIds: string[] = [];
  let frameListeners = 0;
  let readyChecks = 0;
  const projection = createDesktopAssistantSessionProjection({
    ensureReady: async () => {
      readyChecks += 1;
    },
    agentService: {
      onDynamicConversationFrame: () => () => {
        frameListeners += 1;
        return {
          dispose() {
            frameListeners -= 1;
          },
        };
      },
      async subscribeConversationV4(req: { sessionId: string }) {
        subscribedIds.push(req.sessionId);
        if (subscribedIds.length === 2) throw new Error("temporarily unavailable");
        return { ack: { subscriptionId: `sub-${req.sessionId}` } };
      },
      async unsubscribeConversationV4(req: { subscriptionId: string }) {
        unsubscribedIds.push(req.subscriptionId);
      },
    } as never,
    onUpdate() {},
  });

  const watch = (sessionId: string) => projection.watch({ workspacePath: "/local/ws", sessionId });
  for (const id of ["", "   ", "draft-local-session", " draft-local-session "]) await watch(id);
  assert.deepEqual(subscribedIds, []);
  assert.equal(readyChecks, 0);
  assert.equal(frameListeners, 0);

  await Promise.all([watch(" sess-real-42 "), watch("sess-real-42")]);
  await watch("sess-real-42");
  assert.deepEqual(subscribedIds, ["sess-real-42"]);
  assert.equal(readyChecks, 1);
  assert.equal(frameListeners, 1);
  await watch("draft-local-session");
  assert.deepEqual(unsubscribedIds, ["sub-sess-real-42"]);
  assert.equal(frameListeners, 0);

  await watch("sess-real-43");
  assert.equal(frameListeners, 0);
  await watch("sess-real-43");
  assert.deepEqual(subscribedIds, ["sess-real-42", "sess-real-43", "sess-real-43"]);
  projection.stop();
  assert.deepEqual(unsubscribedIds, ["sub-sess-real-42", "sub-sess-real-43"]);
  assert.equal(frameListeners, 0);
});

test("desktopAssistantOverlayBridge authenticates local pipe frames and rejects invalid tokens", async (t) => {
  const received: DesktopAssistantOverlayEventPayload[] = [];
  let resolveExpected!: () => void;
  const gotExpected = new Promise<void>((res) => {
    resolveExpected = res;
  });

  const bridge = createDesktopAssistantOverlayBridge({
    onOverlayEvent: (ev) => {
      received.push(ev);
      if (received.length >= 2) resolveExpected();
    },
  });
  t.after(() => bridge.close());
  await bridge.ready;

  const sendRaw = (payload: Record<string, unknown>) =>
    new Promise<void>((resolveWrite, rejectWrite) => {
      const sock = createConnection(bridge.socketPath);
      sock.once("error", rejectWrite);
      sock.once("connect", () => {
        sock.end(`${JSON.stringify(payload)}\n`, () => resolveWrite());
      });
    });

  // Invalid token must be dropped silently.
  await sendRaw({
    token: "wrong-token",
    events: [{ kind: "cursorMove", x: 10, y: 20, label: "Spoofed" }],
  });

  // Valid token delivers schema-validated events.
  await sendRaw({
    token: bridge.token,
    events: [
      { kind: "cursorMove", x: 320, y: 240, label: "点击 搜索" },
      { kind: "clickRipple", x: 320, y: 240, button: "left", label: "点击 搜索" },
    ],
  });

  await gotExpected;
  assert.deepEqual(received, [
    { kind: "cursorMove", x: 320, y: 240, label: "点击 搜索" },
    { kind: "clickRipple", x: 320, y: 240, button: "left", label: "点击 搜索" },
  ]);
});

test("runtimeEnv strips overlay credentials and native binary path outside trusted node_repl", (t) => {
  t.after(() => resetCapturedLCodeCuaOverlayBridgeEnvForTest());
  resetCapturedLCodeCuaOverlayBridgeEnvForTest();

  const rawEnv = {
    PATH: "/usr/bin",
    [LCODE_CUA_OVERLAY_SOCKET_ENV_KEY]: "\\\\.\\pipe\\lcode-dive-overlay-test",
    [LCODE_CUA_OVERLAY_TOKEN_ENV_KEY]: "deadbeef".repeat(8),
    [LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY]: "/tools/lcode-cua-native",
  };
  const sanitized = sanitizeLCodeRuntimeEnv(rawEnv);
  assert.equal(sanitized[LCODE_CUA_OVERLAY_SOCKET_ENV_KEY], undefined);
  assert.equal(sanitized[LCODE_CUA_OVERLAY_TOKEN_ENV_KEY], undefined);
  assert.equal(sanitized[LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY], undefined);

  const passthrough = buildLCodeToolEnvPassthroughEnv(rawEnv);
  const rawPassthroughJson = JSON.stringify(passthrough);
  assert.ok(
    !rawPassthroughJson.includes("deadbeef"),
    "overlay token must never enter tool passthrough",
  );
  assert.ok(!rawPassthroughJson.includes("lcode-dive-overlay-test"));
  assert.ok(!rawPassthroughJson.includes(LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY));
  assert.ok(!rawPassthroughJson.includes(rawEnv[LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY]));

  const recovered = resolveActiveLCodeCuaOverlayBridgeEnv({});
  assert.equal(recovered[LCODE_CUA_OVERLAY_SOCKET_ENV_KEY], "\\\\.\\pipe\\lcode-dive-overlay-test");
  assert.equal(recovered[LCODE_CUA_OVERLAY_TOKEN_ENV_KEY], "deadbeef".repeat(8));
  assert.equal(recovered[LCODE_CUA_NATIVE_BINARY_PATH_ENV_KEY], "/tools/lcode-cua-native");
});
