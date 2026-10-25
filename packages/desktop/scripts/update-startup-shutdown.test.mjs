import assert from "node:assert/strict";
import test from "node:test";
import { PlatformChannels } from "@lcode/shared";
import { loadMacUpdateRuntime } from "./main-runtime-test-fixture.mjs";

for (const fails of [false, true]) {
  test(`update install waits for Host shutdown and preserves preparation failure (fails=${fails})`, async (t) => {
    const runtime = await loadMacUpdateRuntime(t);
    t.after(() => runtime.initAutoUpdater({ enabled: false }));
    let release, entered;
    const started = new Promise((resolve) => (entered = resolve));
    const barrier = new Promise((resolve) => (release = resolve));
    await runtime.initAutoUpdater({
      onBeforeQuitAndInstall: async () => {
        runtime.testElectron.events.push("prepare-entered");
        entered();
        await barrier;
        if (fails) throw new Error("fixture-host-shutdown-failed");
        runtime.testElectron.events.push("prepare-complete");
      },
    });
    runtime.testElectron.updater.emit("update-available", { version: "4.0.0" });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.testElectron.handlers.get(PlatformChannels.DownloadUpdate)();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
    runtime.testElectron.events.length = 0;
    const install = runtime.testElectron.handlers.get(PlatformChannels.QuitAndInstallUpdate)();
    // 立即挂拒绝处理，避免 fixture 在 barrier 放行后产生未处理 Promise。
    const completed = install.then(
      () => ({ ok: true }),
      (error) => ({ ok: false, error }),
    );
    await started;
    assert.deepEqual(
      runtime.testElectron.events.filter((event) => /^(prepare-|handoff:|exit:)/.test(event)),
      ["prepare-entered"],
    );
    release();
    const result = await completed;
    if (fails) {
      assert.equal(result.ok, false);
      assert.match(result.error.message, /fixture-host-shutdown-failed/);
      assert.equal(
        runtime.testElectron.events.some((event) => /^(handoff:|exit:)/.test(event)),
        false,
      );
    } else {
      assert.equal(result.ok, true);
      assert.deepEqual(
        runtime.testElectron.events.filter((event) => /^(prepare-|handoff:|exit:)/.test(event)),
        ["prepare-entered", "prepare-complete", "handoff:/fixture/verified-LCode.dmg", "exit:0"],
      );
    }
  });
}
