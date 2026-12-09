import assert from "node:assert/strict";
import test from "node:test";
import {
  cliProcessResourceSampleSource,
  ingestCliResourceSample,
  readActiveCliMemoryDiagnosticsCounters,
} from "./processResourceCliSource.js";
import { isMainDebugLogEnabled, serializeDiagnosticLogArg } from "./logger.js";
import type { ProcessRoleSample } from "./processResourceWindowAggregator.js";

const REMOTE_ENV_HASH = "a".repeat(64);

function buildCliSample(input: {
  lane: "chat" | "plugin" | "mcp-status";
  instanceToken: string;
  rssKb: number;
  cpuPercent?: number;
}) {
  return {
    lane: input.lane,
    instanceToken: input.instanceToken,
    rssKb: input.rssKb,
    cpuCores: 0.02,
    cpuPercent: input.cpuPercent ?? 1.5,
    intervalMs: 60_000,
    platform: "linux",
    arch: "x64",
    logicalCpuCount: 8,
    totalMemoryGb: 32,
  };
}

test("CLI memory diagnostics isolate local vs remote surfaces and survive ARMS tick phase mismatch", (t) => {
  cliProcessResourceSampleSource.reset?.();
  t.after(() => cliProcessResourceSampleSource.reset?.());

  const t0 = 1_000_000;
  ingestCliResourceSample(
    buildCliSample({ lane: "chat", instanceToken: "local-chat-1", rssKb: 210_000 }),
    "local",
    undefined,
    t0,
  );
  ingestCliResourceSample(
    buildCliSample({ lane: "chat", instanceToken: "local-chat-2", rssKb: 190_000 }),
    "local",
    undefined,
    t0,
  );
  ingestCliResourceSample(
    buildCliSample({ lane: "plugin", instanceToken: "local-plugin", rssKb: 120_000 }),
    "local",
    undefined,
    t0,
  );
  ingestCliResourceSample(
    buildCliSample({ lane: "chat", instanceToken: "remote-chat-1", rssKb: 727_988 }),
    "remote",
    REMOTE_ENV_HASH,
    t0,
  );
  ingestCliResourceSample(
    buildCliSample({ lane: "plugin", instanceToken: "remote-plugin", rssKb: 219_356 }),
    "remote",
    REMOTE_ENV_HASH,
    t0,
  );

  // 模拟 ARMS 60s 采样已先在非第 6 拍交付（此时后续拍 sample() 返回空列表）。
  const deliveredFirstTick: ProcessRoleSample[] = [];
  cliProcessResourceSampleSource.sample?.({
    now: t0 + 10_000,
    addRoleSample: (sample) => deliveredFirstTick.push(sample),
    addRoleHeapSample: () => {},
    addAppProcessTotals: () => {},
    onError: () => {},
  });
  assert.equal(deliveredFirstTick.length, 4);

  const deliveredLogTick: ProcessRoleSample[] = [];
  cliProcessResourceSampleSource.sample?.({
    now: t0 + 20_000,
    addRoleSample: (sample) => deliveredLogTick.push(sample),
    addRoleHeapSample: () => {},
    addAppProcessTotals: () => {},
    onError: () => {},
  });
  assert.equal(deliveredLogTick.length, 0, "ARMS window must not double-count within 60s");

  // 即便本拍 ARMS 未再次投递，`[memory] role=main` 仍能准确读取本地与远端分离的存活 CLI RSS。
  const counters = readActiveCliMemoryDiagnosticsCounters(t0 + 20_000);
  assert.deepEqual(counters, {
    "ws.cli_chat": 400_000,
    "ws.cli_aux": 120_000,
    "remote_ws.cli_chat": 727_988,
    "remote_ws.cli_aux": 219_356,
  });

  // 超过 2 个采样周期（>120s）未续期的本地实例自动过期，远端续期实例保留。
  ingestCliResourceSample(
    buildCliSample({ lane: "chat", instanceToken: "remote-chat-1", rssKb: 730_000 }),
    "remote",
    REMOTE_ENV_HASH,
    t0 + 90_000,
  );
  const afterLocalIdleExit = readActiveCliMemoryDiagnosticsCounters(t0 + 130_000);
  assert.deepEqual(afterLocalIdleExit, {
    "remote_ws.cli_chat": 730_000,
  });
});

test("main logger disables debug in packaged production env and preserves Error fields in JSON", () => {
  assert.equal(isMainDebugLogEnabled({}), false);
  assert.equal(isMainDebugLogEnabled({ NODE_ENV: undefined }), false);
  assert.equal(isMainDebugLogEnabled({ LCODE_RUNTIME_ENV: "production" }), false);
  assert.equal(isMainDebugLogEnabled({ LCODE_RUNTIME_ENV: "test" }), false);
  assert.equal(isMainDebugLogEnabled({ LCODE_RUNTIME_ENV: "development" }), true);

  const err = Object.assign(new Error("rollout fetch timed out"), { code: "ETIMEDOUT" });
  const serialized = JSON.parse(serializeDiagnosticLogArg({ error: err, enabled: true })) as {
    enabled: boolean;
    error: { name: string; message: string; code: string };
  };
  assert.equal(serialized.enabled, true);
  assert.equal(serialized.error.name, "Error");
  assert.equal(serialized.error.message, "rollout fetch timed out");
  assert.equal(serialized.error.code, "ETIMEDOUT");
});
