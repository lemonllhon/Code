import assert from "node:assert/strict";
import test from "node:test";
import { petDisplayModeSchema, petDisplaySurfaces } from "./petMarket.js";
import { appSettingsSchema, appSettingsPatchSchema } from "./validationAppSettings.js";

test("宠物显示枚举旧配置兼容、patch 校验和五位置投影", () => {
  assert.equal(appSettingsSchema.parse({}).desktopPetDisplayMode, "all");
  assert.equal(appSettingsPatchSchema.parse({}).desktopPetDisplayMode, undefined);
  assert.equal(
    appSettingsPatchSchema.safeParse({ desktopPetDisplayMode: "unknown" }).success,
    false,
  );
  for (const [mode, closed, opened] of [
    ["all", [true, false, true], [false, true, false]],
    ["conversation", [true, false, false], [true, false, false]],
    ["quick", [false, false, false], [false, true, false]],
    ["desktop", [false, false, true], [false, false, true]],
    ["off", [false, false, false], [false, false, false]],
  ] as const) {
    assert.equal(petDisplayModeSchema.parse(mode), mode);
    assert.equal(
      appSettingsSchema.parse({ desktopPetDisplayMode: mode }).desktopPetDisplayMode,
      mode,
    );
    assert.deepEqual(Object.values(petDisplaySurfaces(mode, false)), closed);
    assert.deepEqual(Object.values(petDisplaySurfaces(mode, true)), opened);
  }
});
