import assert from "node:assert/strict";
import test from "node:test";
import type { IServerChannel } from "@lcode/rpc";
import { ICuaPermissionService, ServiceCollection } from "@lcode/services";
import { attachCuaDiagnostics } from "./cuaDiagnosticsAttachment.js";

test("diagnostics are bound to the local desktop attachment and retire with its connection", async () => {
  const seen: string[] = [];
  const done = Promise.withResolvers<void>();
  const services = new ServiceCollection().register(ICuaPermissionService, {
    async testInput(_path, _key, runId) {
      seen.push("start:" + runId);
      await done.promise;
      return { ok: true };
    },
    async cancelInputTest(_path, _key, runId) {
      seen.push("cancel:" + runId);
      done.resolve();
    },
    async testWindowRead() {
      seen.push("read");
      return { ok: true };
    },
    async getStatus() {
      return { available: false, reason: "fixture" };
    },
    async restartHelper() {
      return { ok: false };
    },
    async probeAssistantCapabilities() {
      seen.push("probeAssistantCapabilities");
      return {
        cuaEnabled: true,
        helperCompatible: true,
        permissionsReady: true,
        pointerContextAvailable: true,
      };
    },
    async listTargetWindows() {
      seen.push("listTargetWindows");
      return { ok: true, windows: [], pointerContextAvailable: true };
    },
    async readConfirmedTargetScope() {
      seen.push("readConfirmedTargetScope");
      return { ok: false, reason: "unavailable" };
    },
  });
  function attach(kind: "local" | "remote", mode: "desktop-continuous" | "web-remote-replayable") {
    const overrides = new Map<string, unknown>();
    const release = attachCuaDiagnostics(overrides, services, mode, kind);
    const channels = new Map<string, IServerChannel>();
    services.exposeOnChannelServer(
      { registerChannel: (name, channel) => channels.set(name, channel) },
      overrides,
    );
    return {
      release,
      invoke: (cmd: string) =>
        channels
          .get(ICuaPermissionService.channelName)!
          .call("fixture", cmd, ["/local", "local", "run-id", "zh-CN"]),
    };
  }
  for (const kind of ["local", "remote"] as const) {
    for (const mode of ["desktop-continuous", "web-remote-replayable"] as const) {
      if (kind === "local" && mode === "desktop-continuous") continue;
      const a = attach(kind, mode);
      for (const cmd of [
        "testWindowRead",
        "testInput",
        "cancelInputTest",
        "probeAssistantCapabilities",
        "listTargetWindows",
        "readConfirmedTargetScope",
      ])
        await assert.rejects(async () => a.invoke(cmd), /Method not found/);
      a.release();
    }
  }
  assert.deepEqual(seen, []);
  const a = attach("local", "desktop-continuous"),
    b = attach("local", "desktop-continuous");
  await a.invoke("testWindowRead");
  await a.invoke("probeAssistantCapabilities");
  await a.invoke("listTargetWindows");
  await a.invoke("readConfirmedTargetScope");
  const running = a.invoke("testInput");
  await b.invoke("cancelInputTest");
  b.release();
  assert.deepEqual(seen.slice(), [
    "read",
    "probeAssistantCapabilities",
    "listTargetWindows",
    "readConfirmedTargetScope",
    "start:run-id",
  ]);
  a.release();
  await running;
  assert.deepEqual(seen.slice(), [
    "read",
    "probeAssistantCapabilities",
    "listTargetWindows",
    "readConfirmedTargetScope",
    "start:run-id",
    "cancel:run-id",
  ]);
});
