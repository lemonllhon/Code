import assert from "node:assert/strict";
import test from "node:test";
import { DefaultRuntimeConfig } from "@lcode/contracts";
import type { ConfigResult } from "@lcode/adapters/config";
import { resolveAppRuntimeConfig } from "./runtime-config.js";
import type { LCodeAppOptions } from "./types.js";

test("bootstrap injects capability strategy independently from supplier and permission config", () => {
  for (const mode of [undefined, "full", "shadow", "grouped"] as const) {
    const config = structuredClone(DefaultRuntimeConfig);
    const before = structuredClone(config);
    const result = resolveAppRuntimeConfig({
      cliStorageRoot: "fixture-storage",
      configResult: { config } as ConfigResult,
      options: { runtimeConfig: mode ? { capabilityExposure: mode } : {} } as LCodeAppOptions,
      subagentOutputRootDir: "fixture-agents",
      workingDirectory: "fixture-workspace",
    });
    assert.equal(result.runtimeConfig.capabilityExposure, mode);
    assert.deepEqual(config, before);
  }
});

test("explicit LSP denial survives remote discovery and Explore mode", () => {
  const config = structuredClone(DefaultRuntimeConfig);
  const result = resolveAppRuntimeConfig({
    cliStorageRoot: "fixture-storage",
    configResult: {
      config: { ...config, permission: { ...config.permission, disallowedTools: ["LSP"] } },
    } as ConfigResult,
    options: { runtimeConfig: { toolDisallowlist: ["Bash"] } } as unknown as LCodeAppOptions,
    subagentOutputRootDir: "fixture-agents",
    workingDirectory: "fixture-workspace",
  });
  assert.deepEqual(result.runtimeConfig.toolDisallowlist, ["Bash", "LSP"]);
});
