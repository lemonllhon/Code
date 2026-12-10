import assert from "node:assert/strict";
import test from "node:test";
import { petDisplayModeSchema, petDisplaySurfaces } from "./petMarket.js";
import { appSettingsSchema, appSettingsPatchSchema } from "../settings/validationAppSettings.js";

test("宠物显示枚举旧配置兼容、patch 校验和四位置投影", () => {
  assert.equal(appSettingsSchema.parse({}).desktopPetDisplayMode, "all");
  assert.equal(appSettingsPatchSchema.parse({}).desktopPetDisplayMode, undefined);
  assert.equal(
    appSettingsPatchSchema.safeParse({ desktopPetDisplayMode: "unknown" }).success,
    false,
  );
  // 仅会话位置已移除：旧持久化值 conversation 冷读迁移为 off，不再让整份设置解析回退默认。
  assert.equal(
    appSettingsSchema.parse({ desktopPetDisplayMode: "conversation" }).desktopPetDisplayMode,
    "off",
  );
  assert.equal(
    appSettingsPatchSchema.parse({ desktopPetDisplayMode: "conversation" }).desktopPetDisplayMode,
    "off",
  );
  for (const [mode, closed, opened] of [
    ["all", [false, true], [true, false]],
    ["quick", [false, false], [true, false]],
    ["desktop", [false, true], [false, true]],
    ["off", [false, false], [false, false]],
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
