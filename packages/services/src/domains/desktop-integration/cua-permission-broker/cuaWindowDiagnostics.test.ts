import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { mintBrokerSocketPath, okResponse, serializeResponse } from "@lcode/lcode-cua/broker";
import { diagnoseDesktopWindow } from "./cuaWindowDiagnostics.js";

test("Desktop diagnostics negotiate with the current Helper and skip unknown or ungranted probes", async (t) => {
  const socketPath = mintBrokerSocketPath();
  const transport = { socketPath, pluginAuthority: "u".repeat(64), generation: 5, pid: 42 };
  const calls: string[] = [];
  let old = false;
  const server = createServer((socket) => {
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      raw += chunk;
      if (!raw.endsWith("\n")) return;
      const { method, params, generation, capability, id } = JSON.parse(raw);
      assert.equal(generation, transport.generation);
      assert.equal(capability, transport.pluginAuthority);
      calls.push(method);
      const respond = (value: unknown) => socket.end(serializeResponse(okResponse(value, { id })));
      switch (method) {
        case "broker_info":
          respond({
            bundleId: null,
            pid: 42,
            ...(!old ? { helperVersion: "1.0.8", features: ["inputProbe", "interrupt"] } : {}),
          });
          break;
        case "permission_status":
          assert.deepEqual(params, { probeInput: true });
          respond({ keyboard: true, pointer: false, text: true, ignored: "PRIVATE" });
          break;
        case "execute":
          assert.equal(params.method, "get_app_state");
          assert.deepEqual(params.input, { app_ref: { pid: 21 }, include_screenshot: false });
          respond({
            content: [],
            structuredContent: { app: { pid: 21 }, window: {}, elements: [{}] },
          });
          break;
        case "close_session":
          respond({ closed: true });
          break;
        default:
          assert.fail("Unexpected native action " + method);
      }
    });
  });
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(socketPath, resolve),
  );
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const params = { transport, pid: 21, workspacePath: "/local", isCurrent: () => true };
  const info = { helperVersion: "1.0.8", features: ["inputProbe", "interrupt"] };
  assert.deepEqual(
    await diagnoseDesktopWindow({ ...params, hasMacPermissions: async () => false }),
    { ok: false, reason: "permission-required", diagnostics: info },
  );
  assert.deepEqual(calls.splice(0), ["broker_info"]);
  let current = true;
  assert.deepEqual(
    await diagnoseDesktopWindow({
      ...params,
      isCurrent: () => current,
      hasMacPermissions: async () => {
        current = false;
        return true;
      },
    }),
    { ok: false, reason: "unavailable" },
  );
  assert.deepEqual(calls.splice(0), ["broker_info"]);
  assert.deepEqual(await diagnoseDesktopWindow(params), {
    ok: true,
    diagnostics: { ...info, keyboard: true, pointer: false, text: true },
  });
  assert.deepEqual(calls.splice(0), [
    "broker_info",
    "permission_status",
    "execute",
    "close_session",
  ]);
  const inputTest = {
    controller: new AbortController(),
    locale: "zh-CN" as const,
    port: {
      postMessage() {
        assert.fail("must not open an unsafe test window");
      },
      on() {},
    },
  };
  assert.deepEqual(await diagnoseDesktopWindow({ ...params, inputTest }), {
    ok: false,
    reason: "input-unsupported",
    diagnostics: { ...info, keyboard: true, pointer: false, text: true },
  });
  assert.deepEqual(calls.splice(0), ["broker_info", "permission_status"]);
  old = true;
  assert.deepEqual(await diagnoseDesktopWindow({ ...params, inputTest }), {
    ok: false,
    reason: "input-unsupported",
    diagnostics: {},
  });
  assert.deepEqual(calls.splice(0), ["broker_info"]);
  assert.deepEqual(await diagnoseDesktopWindow(params), { ok: true, diagnostics: {} });
  assert.deepEqual(calls.splice(0), ["broker_info", "execute", "close_session"]);
  assert.deepEqual(await diagnoseDesktopWindow({ ...params, isCurrent: () => false }), {
    ok: false,
    reason: "unavailable",
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(
    await diagnoseDesktopWindow({ ...params, transport: { ...transport, pid: 43 } }),
    { ok: false, reason: "unavailable" },
  );
  assert.deepEqual(calls, ["broker_info"]);
});
