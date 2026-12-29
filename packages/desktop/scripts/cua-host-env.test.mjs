import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadSource } from "./main-runtime-test-fixture.mjs";

test("packaged Host strips development overrides regardless of inherited key casing", async (t) => {
  for (const packaged of [true, false]) {
    const runtime = await loadSource(
      t,
      "src/main/lifecycle/desktopRuntimeEnv.ts",
      {
        "./desktopElectronApp.js": `export const isElectronAppPackaged=()=>${packaged};export const getElectronAppPath=()=>'';`,
        "@lcode/services/desktop-main":
          "export const listSSHConfigAliasesFromLocalConfig=async()=>[];export const getAppConfigDir=()=>'';export const getDataBaseDir=()=>'';export const LCODE_CUA_BUNDLED_HELPER_APP_PATH_ENV='helper';export const LCODE_WINDOWS_APP_INSTALL_DIR_ENV='install';",
      },
      { define: { "process.resourcesPath": JSON.stringify(join(tmpdir(), "test-resources")) } },
    );
    const overrides = {
      LCODE_CUA_DEV_ROOT: "fixture",
      lcode_cua_dev_root: "fixture",
      LCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL: "1",
      lcode_cua_helper_allow_unsigned_local: "1",
    };
    const result = runtime.buildHostProcessEnv(overrides);
    for (const key of Object.keys(overrides))
      assert.equal(Object.hasOwn(result, key), !packaged, key);
  }
});
