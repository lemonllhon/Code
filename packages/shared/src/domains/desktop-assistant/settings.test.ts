import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_DESKTOP_ASSISTANT_SETTINGS,
  desktopAssistantDiagnosticEntrySchema,
  desktopAssistantSettingsSchema,
  resolveDesktopAssistantSettings,
} from "./settings.js";
import { appSettingsPatchSchema, appSettingsSchema } from "../settings/validationAppSettings.js";

test("AppSettings provides deterministic Desktop Assistant defaults and rejects invalid values", () => {
  const defaults = appSettingsSchema.parse({});
  assert.deepEqual(defaults.desktopAssistant, DEFAULT_DESKTOP_ASSISTANT_SETTINGS);
  assert.equal(defaults.desktopAssistant?.enabled, true);
  assert.equal(defaults.desktopAssistant?.showSidebarEntry, true);
  assert.equal(defaults.desktopAssistant?.placement, "top");
  assert.equal(defaults.desktopAssistant?.alwaysOnTop, true);
  assert.equal(defaults.desktopAssistant?.progressDetail, "compact");
  assert.equal(defaults.desktopAssistant?.voiceAutoSubmit, true);
  assert.equal(defaults.desktopAssistant?.smoothActionMode, true);
  assert.equal(defaults.desktopAssistant?.vadSilenceAutoStop, true);
  assert.equal(defaults.desktopAssistant?.overlayEnabled, true);

  const updated = appSettingsPatchSchema.parse({
    desktopAssistant: {
      enabled: true,
      showSidebarEntry: false,
      placement: "floating",
      alwaysOnTop: false,
      progressDetail: "detailed",
      voiceAutoSubmit: false,
      smoothActionMode: false,
      vadSilenceAutoStop: false,
      overlayEnabled: false,
    },
  });
  assert.deepEqual(resolveDesktopAssistantSettings(updated.desktopAssistant), {
    enabled: true,
    showSidebarEntry: false,
    placement: "floating",
    alwaysOnTop: false,
    progressDetail: "detailed",
    voiceAutoSubmit: false,
    smoothActionMode: false,
    vadSilenceAutoStop: false,
    overlayEnabled: false,
  });

  assert.equal(
    desktopAssistantSettingsSchema.safeParse({
      ...DEFAULT_DESKTOP_ASSISTANT_SETTINGS,
      placement: "left",
    }).success,
    false,
  );
  assert.equal(
    desktopAssistantSettingsSchema.safeParse({
      ...DEFAULT_DESKTOP_ASSISTANT_SETTINGS,
      unexpectedSecret: "no",
    }).success,
    false,
  );
});

test("diagnostics schema stays strictly metadata-only and rejects transcript/business payload fields", () => {
  assert.equal(
    desktopAssistantDiagnosticEntrySchema.safeParse({
      timestamp: 1000,
      category: "component",
      code: "component_ready",
      durationMs: 12,
      version: "0.1.0",
    }).success,
    true,
  );
  assert.equal(
    desktopAssistantDiagnosticEntrySchema.safeParse({
      timestamp: 1000,
      category: "dictation",
      code: "final",
      transcript: "do not persist speech text",
    }).success,
    false,
  );
});
