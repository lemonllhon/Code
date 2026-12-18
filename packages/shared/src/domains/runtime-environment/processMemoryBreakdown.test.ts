import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSanitizedMemoryBreakdownExport,
  classifyFullStackMemoryBreakdown,
  computeSoftMemoryCeilingBytes,
} from "./processMemoryBreakdown.js";
import { resolveSoftMemoryCeiling } from "../../node/runtimeMemoryBudget.js";

const MIB = 1024 * 1024;

test("classifyFullStackMemoryBreakdown buckets Electron, Host, Agent, execd, per-language LSP, and MCP", () => {
  const breakdown = classifyFullStackMemoryBreakdown({
    sampledAt: Date.UTC(2026, 11, 18, 12, 0, 0),
    logicalCpuCount: 8,
    system: {
      cpuPercent: 18,
      memoryTotalBytes: 2048 * MIB,
      memoryUsedBytes: 1200 * MIB,
    },
    app: {
      cpuPercent: 8,
      memoryBytes: 600 * MIB,
    },
    processes: [
      {
        pid: 1001,
        name: "lcode-main",
        category: "base",
        groupKey: "main",
        groupLabel: "Main",
        cpuPercent: 1,
        memoryBytes: 120 * MIB,
        sampled: true,
      },
      {
        pid: 1002,
        name: "lcode-local-host",
        category: "base",
        groupKey: "host",
        groupLabel: "Host",
        cpuPercent: 1,
        memoryBytes: 90 * MIB,
        sampled: true,
      },
      {
        pid: 1003,
        name: "lcode-agent-workspace",
        category: "base",
        groupKey: "cli",
        groupLabel: "Agent",
        cpuPercent: 2,
        memoryBytes: 140 * MIB,
        sampled: true,
      },
      {
        pid: 1004,
        name: "lcode-execd.exe",
        category: "base",
        groupKey: "utility",
        groupLabel: "execd",
        cpuPercent: 0.2,
        memoryBytes: 18 * MIB,
        sampled: true,
      },
      {
        pid: 1005,
        name: "typescript-language-server",
        category: "base",
        groupKey: "lsp",
        groupLabel: "LSP",
        cpuPercent: 1.5,
        memoryBytes: 110 * MIB,
        sampled: true,
      },
      {
        pid: 1006,
        name: "rust-analyzer",
        category: "base",
        groupKey: "lsp",
        groupLabel: "LSP",
        cpuPercent: 1,
        memoryBytes: 82 * MIB,
        sampled: true,
      },
      {
        pid: 1007,
        name: "mcp-github",
        category: "community-plugin",
        groupKey: "github",
        groupLabel: "github",
        cpuPercent: 0.3,
        memoryBytes: 40 * MIB,
        sampled: true,
      },
    ],
  });

  const byRole = new Map(breakdown.stacks.map((s) => [s.role, s]));
  assert.equal(byRole.get("electron")?.memoryBytes, 120 * MIB);
  assert.equal(byRole.get("host")?.memoryBytes, 90 * MIB);
  assert.equal(byRole.get("agent")?.memoryBytes, 140 * MIB);
  assert.equal(byRole.get("execd")?.memoryBytes, 18 * MIB);
  assert.equal(byRole.get("lsp")?.memoryBytes, 192 * MIB);
  assert.equal(byRole.get("mcp")?.memoryBytes, 40 * MIB);
  assert.deepEqual(
    breakdown.lspByLanguage.map((l) => [l.language, l.memoryBytes]),
    [
      ["TypeScript / JS", 110 * MIB],
      ["Rust", 82 * MIB],
    ],
  );
  // 2048 MiB / 4 = 512 MiB soft ceiling; 600 MiB > 512 MiB -> overSoftCeiling
  assert.equal(breakdown.softCeilingBytes, 512 * MIB);
  assert.equal(breakdown.overSoftCeiling, true);

  const sanitized = JSON.stringify(buildSanitizedMemoryBreakdownExport(breakdown));
  assert.equal(sanitized.includes("1001"), false);
  assert.equal(sanitized.includes("lcode-execd.exe"), false);
  assert.equal(sanitized.includes("TypeScript / JS"), true);
});

test("resolveSoftMemoryCeiling computes quarter of usable cgroup/host RAM with 256 MiB floor and respects user NODE_OPTIONS", async () => {
  assert.equal(computeSoftMemoryCeilingBytes(512 * MIB), 256 * MIB);
  assert.equal(computeSoftMemoryCeilingBytes(8192 * MIB), 2048 * MIB);

  const auto = await resolveSoftMemoryCeiling({
    probe: {
      platform: "darwin",
      totalBytes: 2048 * MIB,
      constrainedBytes: 0,
      availableBytes: 1500 * MIB,
      freeBytes: 1500 * MIB,
      readText: async () => "",
    },
  });
  assert.equal(auto.source, "auto-quarter-limit");
  assert.equal(auto.ceilingBytes, 512 * MIB);

  const floored = await resolveSoftMemoryCeiling({
    probe: {
      platform: "win32",
      totalBytes: 512 * MIB,
      constrainedBytes: 0,
      availableBytes: 300 * MIB,
      freeBytes: 300 * MIB,
      readText: async () => "",
    },
  });
  assert.equal(floored.ceilingBytes, 256 * MIB);

  const override = await resolveSoftMemoryCeiling({
    probe: {
      platform: "linux",
      totalBytes: 4096 * MIB,
      constrainedBytes: 0,
      availableBytes: 2000 * MIB,
      freeBytes: 2000 * MIB,
      readText: async () => "",
    },
    nodeOptions: "--max-old-space-size=700",
  });
  assert.equal(override.source, "user-node-options");
  assert.equal(override.ceilingBytes, 700 * MIB);
});
