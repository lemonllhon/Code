import assert from "node:assert/strict";
import test from "node:test";
import type { McpServerConfig } from "@lcode/contracts";
import { resolveVersionNegotiation } from "./adapter-protocol.js";

test("auto negotiation preserves its default and accepts custom probe budgets", () => {
  const config: McpServerConfig = { type: "stdio", command: "fixture" };
  for (const [timeoutMs, versionProbeTimeoutMs, expected] of [
    [60_000, undefined, 5_000],
    [2_000, undefined, 1_000],
    [60_000, 20_000, 20_000],
    [60_000, 250, 250],
    [10_000, 20_000, 5_000],
    [1, 20_000, 1],
  ] as const) {
    assert.deepEqual(resolveVersionNegotiation({ ...config, versionProbeTimeoutMs }, timeoutMs), {
      mode: "auto",
      probe: { timeoutMs: expected },
    });
  }
});

test("modern pin defaults to the full startup budget and honors a custom cap", () => {
  const config: McpServerConfig = {
    type: "http",
    url: "https://fixture.test/mcp",
    protocolVersion: "2026-07-28",
  };
  for (const [versionProbeTimeoutMs, expected] of [
    [undefined, 30_000],
    [12_000, 12_000],
    [60_000, 30_000],
  ] as const) {
    assert.deepEqual(resolveVersionNegotiation({ ...config, versionProbeTimeoutMs }, 30_000), {
      mode: { pin: "2026-07-28" },
      probe: { timeoutMs: expected },
    });
  }
});

test("legacy and SSE do not create a version probe", () => {
  for (const config of [
    { type: "stdio", command: "fixture", protocolVersion: "legacy" },
    { type: "sse", url: "https://fixture.test/sse" },
  ] as const) {
    assert.deepEqual(
      resolveVersionNegotiation({ ...config, versionProbeTimeoutMs: 20_000 }, 60_000),
      {
        mode: "legacy",
      },
    );
  }
});
