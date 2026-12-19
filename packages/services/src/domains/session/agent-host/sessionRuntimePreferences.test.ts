import assert from "node:assert/strict";
import test from "node:test";
import { buildLocalSessionRuntimePreferences } from "./sessionRuntimePreferences.js";

test("global execution policy shares both original preference scopes and defaults keep optional wire fields absent", () => {
  for (const scope of ["runtime-materialization", "user-execution"] as const) {
    assert.equal(
      Object.hasOwn(buildLocalSessionRuntimePreferences({}, scope), "privacyProtectionEnabled"),
      false,
    );
    const policy = {
      context: { mode: "custom" as const, targetTokens: 96000 },
      privacy: { emails: true, media: "block" as const },
    };
    for (const enabled of [true, false]) {
      const result = buildLocalSessionRuntimePreferences(
        { privacyProtectionEnabled: enabled, providerExecutionPolicy: policy },
        scope,
      );
      assert.equal(result.privacyProtectionEnabled, enabled);
      assert.deepEqual(result.providerExecutionPolicy, policy);
    }
  }
});

test("local Host sends workspace storage explicitly but profile keeps the older wire shape", () => {
  for (const scope of ["runtime-materialization", "user-execution"] as const) {
    for (const memoryStorageLocation of [undefined, "profile"] as const)
      assert.equal(
        Object.hasOwn(
          buildLocalSessionRuntimePreferences({ memoryStorageLocation }, scope),
          "memoryStorageLocation",
        ),
        false,
      );
    assert.equal(
      buildLocalSessionRuntimePreferences(
        { memoryEnabled: false, memoryStorageLocation: "workspace" },
        scope,
      ).memoryStorageLocation,
      "workspace",
    );
  }
});

test("local preference construction preserves current feature defaults and omits terminal-only shell", () => {
  const integratedTerminalShell = {
    mode: "shell" as const,
    id: "pwsh",
    label: "PowerShell",
    path: "pwsh",
    dialect: "powershell" as const,
  };
  const settings = {
    memoryEnabled: true,
    sessionRecallEnabled: true,
    memoryStorageLocation: "workspace" as const,
    integratedTerminalShell,
  };
  const materialized = buildLocalSessionRuntimePreferences(settings, "runtime-materialization");
  assert.equal(materialized.nativeSearchEnhancementsEnabled, true);
  assert.equal(materialized.askUserQuestionAutoResolutionEnabled, true);
  assert.equal(materialized.memoryEnabled, true);
  assert.equal(materialized.sessionRecallEnabled, true);
  assert.equal(Object.hasOwn(materialized, "integratedTerminalShell"), false);
  assert.equal(
    Object.hasOwn(
      buildLocalSessionRuntimePreferences(settings, "user-execution"),
      "integratedTerminalShell",
    ),
    false,
  );
});

test("local Host freezes a positive storage revision even when switching back to profile", () => {
  for (const scope of ["runtime-materialization", "user-execution"] as const) {
    for (const memoryStorageRevision of [undefined, 0])
      assert.equal(
        Object.hasOwn(
          buildLocalSessionRuntimePreferences({ memoryStorageRevision }, scope),
          "memoryStorageRevision",
        ),
        false,
      );
    for (const memoryStorageLocation of ["profile", "workspace"] as const) {
      const preferences = buildLocalSessionRuntimePreferences(
        { memoryStorageLocation, memoryStorageRevision: 3 },
        scope,
      );
      assert.equal(preferences.memoryStorageRevision, 3);
      assert.equal(preferences.memoryStorageLocation ?? "profile", memoryStorageLocation);
    }
  }
});

test("U08 webSearchFallback keeps default wire shape absent when disabled and passes through when enabled", () => {
  for (const scope of ["runtime-materialization", "user-execution"] as const) {
    assert.equal(
      Object.hasOwn(buildLocalSessionRuntimePreferences({}, scope), "webSearchFallback"),
      false,
    );
    assert.equal(
      Object.hasOwn(
        buildLocalSessionRuntimePreferences(
          {
            webSearchFallback: {
              enabled: false,
              provider: "search1api",
              apiKey: "k",
              crawlResults: 0,
              maxResults: 8,
            },
          },
          scope,
        ),
        "webSearchFallback",
      ),
      false,
    );
    const enabled = {
      enabled: true,
      provider: "tavily" as const,
      apiKey: "tvly-key",
      crawlResults: 2,
      maxResults: 6,
    };
    assert.deepEqual(
      buildLocalSessionRuntimePreferences({ webSearchFallback: enabled }, scope).webSearchFallback,
      enabled,
    );
  }
});

test("memory observation stays omitted on the wire when default-on and emits false on opt-out", () => {
  for (const scope of ["runtime-materialization", "user-execution"] as const) {
    for (const memoryObservationEnabled of [undefined, true] as const) {
      assert.equal(
        Object.hasOwn(
          buildLocalSessionRuntimePreferences({ memoryObservationEnabled }, scope),
          "memoryObservationEnabled",
        ),
        false,
      );
    }
    assert.equal(
      buildLocalSessionRuntimePreferences({ memoryObservationEnabled: false }, scope)
        .memoryObservationEnabled,
      false,
    );
  }
});
