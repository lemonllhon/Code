import assert from "node:assert/strict";
import test from "node:test";
import {
  attributeHostProcessTree,
  createProcessResourceSampler,
  createProcessResourceTableReader,
  type ProcessResourceSample,
} from "./processResourceSampler.js";
import { parseWindowsProcessTable } from "./windowsProcessTableProbe.js";

function makeSample(
  pid: number,
  ppid: number,
  command: string,
  rssKb = 10_240,
  cpuPercent = 0.5,
): [number, ProcessResourceSample] {
  return [pid, { pid, ppid, rssKb, cpuPercent, command }];
}

test("attributeHostProcessTree excludes sampler powershell + conhost subtree and attributes CUA helper to builtin-plugin", () => {
  const hostPid = 23516;
  const agentPid = 27748;
  const cuaHelperPid = 28176;
  const probePowershellPid = 33052;
  const probeConhostPid = 11692;

  const samples = new Map<number, ProcessResourceSample>([
    makeSample(hostPid, 23204, "LCode.exe", 421_000),
    makeSample(agentPid, hostPid, "node.exe", 250_000),
    makeSample(cuaHelperPid, hostPid, "LCode.exe", 96_400),
    makeSample(probePowershellPid, hostPid, "powershell.exe", 74_800),
    makeSample(probeConhostPid, probePowershellPid, "conhost.exe", 7_200),
  ]);

  const attributed = attributeHostProcessTree({
    samples,
    hostPid,
    agents: [
      {
        pid: agentPid,
        provider: "glm",
        workspacePath: "E:/Biancheng/Ai/zcode-full",
        children: [],
      },
    ],
    builtinPluginPids: new Map([[cuaHelperPid, "computer-use"]]),
    excludedRootPids: new Set([probePowershellPid]),
  });

  assert.deepEqual(
    attributed.map((row) => ({
      pid: row.pid,
      category: row.category,
      groupKey: row.groupKey,
      name: row.name,
    })),
    [
      {
        pid: agentPid,
        category: "base",
        groupKey: "cli",
        name: "lcode-agent-glm-zcode-full",
      },
      {
        pid: cuaHelperPid,
        category: "builtin-plugin",
        groupKey: "computer-use",
        name: "LCode",
      },
    ],
  );
});

test("attributeHostProcessTree attributes lcode-execd and its child tools to cli with workspace and lifecycle state", () => {
  const hostPid = 10_000;
  const agentPid = 10_100;
  const execdPid = 10_200;
  const execdToolPid = 10_201;
  const mcpPid = 10_300;

  const samples = new Map<number, ProcessResourceSample>([
    makeSample(hostPid, 9_000, "LCode.exe", 300_000),
    makeSample(agentPid, hostPid, "node.exe", 180_000),
    makeSample(execdPid, agentPid, "lcode-execd.exe", 42_000),
    makeSample(execdToolPid, execdPid, "git.exe", 8_000),
    makeSample(mcpPid, agentPid, "node.exe", 64_000),
  ]);

  const attributed = attributeHostProcessTree({
    samples,
    hostPid,
    agents: [
      {
        pid: agentPid,
        provider: "anthropic",
        workspacePath: "E:/Biancheng/Ai/zcode-full",
        children: [
          {
            pid: execdPid,
            kind: "execd",
            serverName: "lcode-execd",
            mcpSource: "builtin",
            ownerKind: "workspace-pool",
            lifecycleState: "trimmed",
          },
          {
            pid: mcpPid,
            kind: "mcp",
            serverName: "context7",
            mcpSource: "custom",
          },
        ],
      },
    ],
  });

  assert.deepEqual(
    attributed.map((row) => ({
      pid: row.pid,
      category: row.category,
      groupKey: row.groupKey,
      name: row.name,
    })),
    [
      {
        pid: agentPid,
        category: "base",
        groupKey: "cli",
        name: "lcode-agent-anthropic-zcode-full",
      },
      {
        pid: execdPid,
        category: "base",
        groupKey: "cli",
        name: "lcode-execd (zcode-full · trimmed)",
      },
      {
        pid: execdToolPid,
        category: "base",
        groupKey: "cli",
        name: "git",
      },
      {
        pid: mcpPid,
        category: "community-plugin",
        groupKey: "custom:context7",
        name: "context7",
      },
    ],
  );
});

test("parseWindowsProcessTable and createProcessResourceSampler compute normalized CPU deltas", async () => {
  let tick = 0;
  const snapshots = [
    "100 10 20480000 1000000 node.exe\r\n200 100 4096000 500000 conhost.exe\r\n",
    "100 10 20480000 3000000 node.exe\r\n200 100 4096000 500000 conhost.exe\r\n",
  ];
  const parsed = parseWindowsProcessTable(snapshots[0]!);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.rssKb, 20_000);

  const reader = createProcessResourceTableReader({
    platform: "win32",
    execFile: async () => ({ stdout: snapshots[tick++] ?? snapshots[1]! }),
  });
  let nowMs = 1_000;
  const sampler = createProcessResourceSampler({
    readTable: reader,
    now: () => nowMs,
    logicalCpuCount: 2,
  });

  const first = await sampler.sample();
  assert.equal(first?.get(100)?.cpuPercent, 0);
  nowMs = 2_000;
  const second = await sampler.sample();
  // (300ms - 100ms) / 1000ms * 100 / 2 cores = 10%
  assert.equal(second?.get(100)?.cpuPercent, 10);
});
