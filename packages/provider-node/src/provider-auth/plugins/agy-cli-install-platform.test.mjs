import assert from "node:assert/strict";
import { test } from "node:test";
import { agyPlatform, managedAgyPath } from "./agy-cli-install.mjs";

test("maps all supported builds and private paths", () => {
  for (const [os, prefix] of [
    ["win32", "windows"],
    ["darwin", "darwin"],
    ["linux", "linux"],
  ]) {
    for (const [arch, suffix] of [
      ["x64", "amd64"],
      ["arm64", "arm64"],
    ]) {
      assert.equal(agyPlatform(os, arch, false), `${prefix}_${suffix}`);
      if (os === "linux") assert.equal(agyPlatform(os, arch, true), `${prefix}_${suffix}_musl`);
    }
  }
  assert.equal(agyPlatform("linux", "ia32", false), null);
  assert.equal(agyPlatform("android", "arm64", false), null);
  assert.equal(
    managedAgyPath({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "C:\\Users\\u", "win32"),
    "C:\\Users\\u\\AppData\\Local\\lcode-antigravity-cli\\agy.exe",
  );
  assert.equal(
    managedAgyPath({ XDG_DATA_HOME: "/data" }, "/home/u", "linux"),
    "/data/lcode-antigravity-cli/agy",
  );
  assert.equal(
    managedAgyPath({ XDG_DATA_HOME: "relative" }, "/Users/u", "darwin"),
    "/Users/u/.local/share/lcode-antigravity-cli/agy",
  );
});
