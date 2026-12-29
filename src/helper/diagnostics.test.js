import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createHelperBackend } from "../../helper-entry.js";
import {
  createHelperBootstrapCredentials,
  mintBrokerSocketPath,
  parseHelperBootstrapRequest,
} from "../broker/broker.js";
import { HELPER_ADDON_ENV } from "../contracts/broker-helper-constants.js";
import { loadHelperXa11y } from "./helper-permissions.js";
import { preflightLinuxHelperCapabilities, probeHelperInput } from "./linux-helper-preflight.js";

test(
  "missing native component reports a fixed reason code over actual child IPC",
  { timeout: 8000 },
  async (t) => {
    const env = {
      ...process.env,
      [HELPER_ADDON_ENV]: fileURLToPath(new URL("./missing-native-loader.js", import.meta.url)),
    };
    await assert.rejects(
      loadHelperXa11y({ env }),
      (e) =>
        e.details?.reasonCode === "NATIVE_UNAVAILABLE" &&
        !e.message.includes("missing-native-loader"),
    );
    const child = fork(
      fileURLToPath(new URL("../../helper-entry.js", import.meta.url)),
      ["--socket", mintBrokerSocketPath(), "--parent-pid", String(process.pid)],
      { env, execArgv: [] },
    );
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    const exited = once(child, "exit");
    const [raw] = await once(child, "message");
    const request = parseHelperBootstrapRequest(raw);
    assert.equal(request.pid, child.pid);
    const reply = once(child, "message");
    child.send(
      createHelperBootstrapCredentials({ ...request, capability: "t".repeat(64), generation: 0 }),
    );
    const [message] = await reply;
    assert.equal(message.type, "error");
    assert.equal(message.reasonCode, "NATIVE_UNAVAILABLE");
    assert.equal((await exited)[0], 1);
  },
);

test("input diagnostics only inspect initialized interfaces and release the simulator", async () => {
  const calls = [];
  const method = () => calls.push("input");
  const xa11y = {
    inputSim: () => ({
      press: method,
      keyDown: method,
      keyUp: method,
      chord: method,
      click: method,
      moveTo: method,
      scroll: method,
      drag: method,
      mouseDown: method,
      mouseUp: method,
      dispose: async () => calls.push("dispose"),
    }),
  };
  assert.deepEqual(await probeHelperInput(xa11y), { keyboard: true, pointer: true, text: false });
  assert.deepEqual(calls, ["dispose"]);
  assert.deepEqual(
    await probeHelperInput({
      inputSim() {
        throw Error("unavailable");
      },
    }),
    { keyboard: false, pointer: false, text: false },
  );
  assert.deepEqual(
    await probeHelperInput({
      inputSim: () => ({
        typeText: method,
        dispose() {
          throw Error("failed");
        },
      }),
    }),
    { keyboard: false, pointer: false, text: false },
  );
});

test("Linux startup error codes survive failed preflight without interpreting localized messages", async () => {
  for (const [env, code] of [
    [{}, "NO_DISPLAY"],
    [{ WAYLAND_DISPLAY: "wayland-0", XA11Y_LINUX_INPUT_BACKEND: "x11" }, "X11_DISPLAY_REQUIRED"],
    [{ DISPLAY: ":0", XA11Y_LINUX_INPUT_BACKEND: "wrong" }, "INVALID_BACKEND"],
    [{ WAYLAND_DISPLAY: "wayland-0" }, "UINPUT_DENIED"],
    [{ DISPLAY: ":0" }, "ATSPI_UNAVAILABLE"],
  ]) {
    await assert.rejects(
      preflightLinuxHelperCapabilities({
        platform: "linux",
        env,
        accessFile: async () => {
          throw Error("denied");
        },
      }),
      (e) => e.details?.reasonCode === code,
    );
  }
});

test("input diagnostics require verified credentials and cannot trigger screen capture", async () => {
  let probes = 0;
  const backend = createHelperBackend({
    inputProbe: () => {
      probes++;
      return { text: true };
    },
    permissionStatus() {
      throw Error("unexpected capture");
    },
  });
  assert.throws(
    () => backend.permission_status({ probeInput: true }, { anonymous: true }),
    (e) => e.code === "not_authorized",
  );
  assert.equal(probes, 0);
  assert.deepEqual(await backend.permission_status({ probeInput: true }, { anonymous: false }), {
    text: true,
  });
  assert.equal(probes, 1);
});
