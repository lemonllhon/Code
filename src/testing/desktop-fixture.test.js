import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { resolveFixtureElectron } from "./desktop-fixture.js";

test("a standalone desktop fixture only launches the explicitly selected absolute Electron binary", () => {
  assert.throws(() => resolveFixtureElectron({}), /LCODE_CUA_TEST_ELECTRON/u);
  assert.throws(() => resolveFixtureElectron({ LCODE_CUA_TEST_ELECTRON: "electron" }), /absolute/u);
  const binary = resolve("electron");
  assert.equal(resolveFixtureElectron({ LCODE_CUA_TEST_ELECTRON: binary }), binary);
});
