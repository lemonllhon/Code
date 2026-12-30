import assert from "node:assert/strict";
import test from "node:test";
import { join, resolve } from "node:path";
import { readPinnedCuaHelperReleaseConfig } from "../../../scripts/cua-helper-release-registry.mjs";
import {
  resolvePackagedProbe,
  exerciseFixture,
  assertPackagedHelperIdentity,
} from "./packaged-fixture.mjs";

test("packaged probe requires a live Helper with the pinned version and matching PID", async () => {
  const { version } = await readPinnedCuaHelperReleaseConfig();
  const health = { pid: 31, helperVersion: version };
  assert.doesNotThrow(() => assertPackagedHelperIdentity(health, 31, version));
  assert.throws(() => assertPackagedHelperIdentity({ pid: 31 }, 31, version), /version/u);
  assert.throws(
    () => assertPackagedHelperIdentity({ ...health, helperVersion: "1.0.8" }, 31, version),
    /version/u,
  );
  assert.throws(() => assertPackagedHelperIdentity(health, 32, version), /PID/u);
});

test("packaged probes target the matrix architecture and the embedded Helper", () => {
  const dist = resolve("dist");
  for (const arch of ["x64", "arm64"]) {
    const suffix = arch === "arm64" ? "-arm64" : "";
    for (const [platform, dir, file] of [
      ["win32", "win", "LCode.exe"],
      ["linux", "linux", "lcode"],
    ]) {
      const paths = resolvePackagedProbe(dist, platform, arch, { LCODE_ENV: "production" });
      const root = join(dist, dir + suffix + "-unpacked");
      assert.equal(paths.executable, join(root, file));
      assert.equal(paths.helperRoot, join(root, "resources/tools/cua-helper"));
    }
    const mac = resolvePackagedProbe(dist, "darwin", arch, { LCODE_ENV: "production" });
    const root = join(dist, "mac" + suffix, "LCode.app/Contents");
    assert.equal(mac.executable, join(root, "MacOS/LCode"));
    assert.equal(mac.helperRoot, join(root, "Resources/cua-helper/LCode Computer Use.app"));
    assert.equal(mac.helperExecutable, join(mac.helperRoot, "Contents/MacOS/LCode Computer Use"));
  }
  assert.throws(() => resolvePackagedProbe(dist, "win32", "ia32"));
});

test("packaged probes follow the builder identity, defaulting to Preview", () => {
  for (const env of [
    {},
    { LCODE_ENV: "unknown" },
    { LCODE_ENV: "production", LCODE_PREVIEW_IDENTITY: "1" },
  ]) {
    assert.ok(
      resolvePackagedProbe("dist", "win32", "x64", env).executable.endsWith("LCode Preview.exe"),
    );
    assert.ok(
      resolvePackagedProbe("dist", "linux", "x64", env).executable.endsWith("lcode-preview"),
    );
    assert.ok(
      resolvePackagedProbe("dist", "darwin", "x64", env).executable.endsWith("LCode Preview"),
    );
  }
  assert.throws(() =>
    resolvePackagedProbe("dist", "darwin", "x64", { LCODE_PREVIEW_IDENTITY: "true" }),
  );
});

test("the interactive probe refuses an unrelated or ambiguous window before input", async () => {
  const row = { title: "target", window_id: 42 };
  for (const windows of [[], [{ ...row, title: "other" }], [row, row]]) {
    const computer = { list_windows: async () => windows };
    await assert.rejects(exerciseFixture(computer, { pid: 11, title: "target" }), /window/u);
  }
  const actions = [];
  const computer = {
    list_windows: async () => [row],
    get_app_state: async () => ({
      app: { pid: 11 },
      window: row,
      elements: [{ name: "target", editable: true, index: 5 }],
    }),
    set_value: async (args) => {
      actions.push(args);
      return { action_sent: true };
    },
  };
  await exerciseFixture(computer, { pid: 11, title: "target", value: "中文" });
  assert.deepEqual(actions, [{ app_ref: { pid: 11, window_id: 42 }, target: 5, value: "中文" }]);
  await assert.rejects(exerciseFixture(computer, { pid: 12, title: "target" }), /identity/u);
  assert.equal(actions.length, 1);
  row.window_id = null;
  await exerciseFixture(computer, { pid: 11, title: "target", value: "中文" });
  assert.deepEqual(actions[1].app_ref, { pid: 11 });
  computer.list_windows = async () => [row, { title: "other", window_id: null }];
  await assert.rejects(exerciseFixture(computer, { pid: 11, title: "target" }), /window/u);
  assert.equal(actions.length, 2);
});
