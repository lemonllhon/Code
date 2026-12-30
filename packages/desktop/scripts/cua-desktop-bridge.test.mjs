// 使用解包后的 Helper，运行 node --import tsx --test。桌面数据和输入均由测试夹具提供。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createComputerUseRuntime } from "@lcode/lcode-cua";
import { mintBrokerSocketPath, callBrokerMethod, probeHelperHealth } from "@lcode/lcode-cua/broker";
import { hostCuaDesktopRequestSchema } from "@lcode/shared";
import { createCuaPipSessionService } from "../../services/src/domains/desktop-integration/cua-permission-broker/cuaPipSessionService.ts";
import { createClipboardLease } from "../src/main/windows/cuaClipboard.ts";
import { readPinnedCuaHelperReleaseConfig } from "../../../scripts/cua-helper-release-registry.mjs";

const root = process.env.LCODE_CUA_BRIDGE_FIXTURE_ROOT;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
function fakeDesktop() {
  let buffer = { text: "original" };
  const lease = createClipboardLease({
    availableFormats: () => (buffer.html ? ["text/plain", "text/html"] : ["text/plain"]),
    readText: () => buffer.text,
    readHTML: () => buffer.html ?? "",
    write: (value) => {
      buffer = value;
    },
    clear: () => {
      buffer = { text: "" };
    },
  });
  const port = new EventEmitter();
  const events = [];
  const preview = Promise.withResolvers();
  const released = Promise.withResolvers();
  port.postMessage = (frame) => {
    const { command: c, requestId } = hostCuaDesktopRequestSchema.parse(frame);
    events.push(c.kind);
    if (c.kind === "preview") preview.resolve(c.data);
    if (c.kind === "release") {
      lease.release(port, c.leaseId);
      released.resolve();
    }
    if (c.kind === "reset") lease.release(port);
    if (c.kind === "prepare" || c.kind === "verify") {
      const ok =
        c.kind === "prepare" ? lease.acquire(port, c.leaseId, c) : lease.verify(port, c.leaseId);
      port.emit("message", { data: { type: "cua-desktop-result", requestId, ok } });
    }
  };
  const element = {
    pid: 42,
    enabled: true,
    visible: true,
    actions: [],
    bounds: { x: 10, y: 10, width: 120, height: 100 },
    raw: {},
    children: async () => [],
  };
  const field = {
    ...element,
    role: "text_field",
    stableId: "field",
    name: "Query",
    value: "original",
    editable: true,
    focused: true,
  };
  const window = {
    ...element,
    role: "window",
    name: "Fixture",
    stableId: "7",
    raw: { window_id: 7, main: true },
    active: true,
    children: async () => [field],
  };
  const app = {
    name: "Fixture",
    pid: 42,
    isForeground: true,
    asElement: () => ({
      ...element,
      role: "application",
      name: "Fixture",
      raw: { bundle_id: "test.fixture" },
      children: async () => [window],
    }),
    windows: async () => [window],
  };
  const xa11y = {
    App: { list: async () => [app] },
    inputSim: () => ({
      async chord(key, held) {
        assert.equal(key, "v");
        assert.deepEqual(held, ["Ctrl"]);
        assert.match(buffer.html, /<strong>中文<\/strong>/);
        field.value = buffer.text;
      },
    }),
    screenshot: async () => ({
      width: 1,
      height: 1,
      mappingAvailable: true,
      imageToDesktop: (x, y) => [x + 10, y + 10],
      toPng: () => png,
    }),
  };
  return { events, preview, released, port, xa11y, field, read: () => buffer.text };
}

test(
  "managed desktop archive and current client deliver only focused frames and restore rich paste",
  { skip: !root, timeout: 12000 },
  async (t) => {
    const { runHelperProcess } = await import(pathToFileURL(resolve(root, "helper-entry.js")).href);
    const fixture = fakeDesktop();
    const socketPath = mintBrokerSocketPath(),
      capability = randomUUID();
    const auth = { capability, generation: 0 };
    const helper = runHelperProcess({
      args: { socketPath, parentPid: process.pid },
      platform: "win32",
      env: { LCODE_CUA_DESKTOP_CHANNEL: "1" },
      xa11y: fixture.xa11y,
      waitForCredentialBootstrap: async () => auth,
    });
    const initial = await Promise.race([
      probeHelperHealth(socketPath, { ...auth, timeoutMs: 2500 }),
      helper,
    ]);
    t.after(async () => {
      await callBrokerMethod({ socketPath, ...auth, method: "shutdown", params: {} });
      await helper;
    });
    assert.equal(initial.helperVersion, (await readPinnedCuaHelperReleaseConfig()).version);
    for (const feature of [
      "windowPreview",
      "safeInput",
      "turnTakeover",
      "pasteTarget",
      "pointerContext",
      "deviceLease",
    ]) {
      assert.ok(initial.features.includes(feature), `Helper missing ${feature}`);
    }
    assert.ok(!initial.features.includes("richPaste"));
    const service = createCuaPipSessionService({
      parentPort: fixture.port,
      enabled: true,
      resolveCredentials: async () => ({ ...auth, pipSocketPath: socketPath + ".pip" }),
      logger: { info() {}, warn() {}, debug() {} },
    });
    const runtime = createComputerUseRuntime({
      brokerSocketPath: socketPath,
      brokerCapability: capability,
      brokerGeneration: 0,
    });
    const session = { sessionId: "fixture", turnId: "one" };
    const context = { ...session, runtimeScope: "main", workspaceKey: "workspace" };
    try {
      await service.connectDesktop();
      assert.ok((await probeHelperHealth(socketPath, auth)).features.includes("richPaste"));
      assert.ok(!fixture.events.includes("preview"));
      await service.publishFocus({
        kind: "focus-changed",
        sessionId: "fixture",
        revision: 1,
        sourceWindowId: "window-1",
      });
      await service.publishLifecycle({ kind: "turn-started", ...session });
      assert.ok((await probeHelperHealth(socketPath, auth)).features.includes("richPaste"));
      const target = { app_ref: { pid: 42, window_id: 7 } };
      const frame = await runtime.execute({
        toolName: "get_app_state",
        arguments: { ...target, include_screenshot: true },
        context,
      });
      assert.ok(!frame.isError, JSON.stringify(frame.content));
      assert.equal(await fixture.preview.promise, png.toString("base64"));
      const paste = await runtime.execute({
        toolName: "paste",
        arguments: { ...target, format: "md", text: "**中文**" },
        context,
      });
      assert.ok(!paste.isError, JSON.stringify(paste.content));
      await fixture.released.promise;
      assert.equal(fixture.field.value, "中文");
      assert.equal(fixture.read(), "original");
      await service.publishLifecycle({ kind: "turn-ended", ...session });
      assert.ok(fixture.events.includes("hide"));
    } finally {
      service.dispose();
      await runtime.dispose();
    }
  },
);
