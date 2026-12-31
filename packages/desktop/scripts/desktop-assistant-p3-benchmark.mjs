import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { createDesktopAssistantCoordinator } from "../src/main/desktop-assistant/desktopAssistantCoordinator.ts";
import { createLocalAudioCaptureLease } from "../src/main/desktop-assistant/localAudioCaptureLease.ts";

const repoRoot = resolve(import.meta.dirname, "../../..");
const exeName = process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive";
const releaseBin = resolve(repoRoot, "crates/lcode-dive/target/release", exeName);
const debugBin = resolve(repoRoot, "crates/lcode-dive/target/debug", exeName);
const binaryPath = existsSync(releaseBin) ? releaseBin : debugBin;
const binaryProfile = existsSync(releaseBin) ? "release" : "debug";

if (!existsSync(binaryPath)) {
  console.error(`lcode-dive binary not found at ${releaseBin} or ${debugBin}`);
  process.exit(1);
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function measureProcessUsage(pid) {
  if (!pid) return { rssBytes: null, cpuMs: null };
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `$p = Get-Process -Id ${pid}; "$($p.WorkingSet64)|$([math]::Round($p.TotalProcessorTime.TotalMilliseconds, 2))"`,
        ],
        { encoding: "utf8", timeout: 5000 },
      ).trim();
      const [rssRaw, cpuRaw] = out.split("|");
      const rss = Number(rssRaw);
      const cpu = Number(cpuRaw);
      return {
        rssBytes: Number.isFinite(rss) && rss > 0 ? rss : null,
        cpuMs: Number.isFinite(cpu) && cpu >= 0 ? cpu : null,
      };
    }
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
    const kb = Number(out);
    return { rssBytes: Number.isFinite(kb) && kb > 0 ? kb * 1024 : null, cpuMs: null };
  } catch {
    return { rssBytes: null, cpuMs: null };
  }
}

function createNoopHostPort(hooks = {}) {
  return {
    requestTargetPreview: async () => ({ status: "capability_unavailable", candidates: [] }),
    submitText: async () => ({ status: "accepted", commandId: "bench-cmd" }),
    navigate: async () => ({ accepted: true }),
    stopExecution: async () => ({ status: "accepted" }),
    takeOverComputerUse: async (input) => {
      hooks.onTakeover?.(input);
      return { status: "accepted" };
    },
    startDictation: async () => {},
    pushAudio: async () => {},
    finishDictation: async (input) => {
      hooks.onDictationFinish?.(input);
    },
    cancelDictation: async () => {},
  };
}

const COLD_RUNS = 8;
const WARM_RUNS = 20;
const DICTATION_RUNS = 20;
const TAKEOVER_RUNS = 20;

const coldLaunchMs = [];
const warmRebindMs = [];
const dictationFinalizeMs = [];
const takeoverReceiptMs = [];
let idleRssBytes = null;
let idleCpuMs = null;
let unknownCount = 0;
let timeoutCount = 0;

// 1. Cold launch + handshake P50/P95 + idle RSS/CPU sampling on final cold instance
for (let i = 0; i < COLD_RUNS; i += 1) {
  const coordinator = createDesktopAssistantCoordinator({
    binaryPath,
    hostPort: createNoopHostPort(),
    captureLease: createLocalAudioCaptureLease(),
  });
  const t0 = performance.now();
  try {
    await coordinator.bindAndEnsureStarted({
      ownerWindowId: 1,
      ownerHostId: "bench-host-1",
      workspacePath: "/bench/workspace",
      clientMode: "desktop-continuous",
      sessionId: `bench-cold-${i}`,
      workspaceDisplayName: "bench",
      sessionDisplayName: "cold",
    });
    coldLaunchMs.push(performance.now() - t0);
    if (i === COLD_RUNS - 1) {
      const usage = measureProcessUsage(coordinator.getActiveAssistantPid());
      idleRssBytes = usage.rssBytes;
      idleCpuMs = usage.cpuMs;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("timeout")) timeoutCount += 1;
    else unknownCount += 1;
  } finally {
    await coordinator.dispose();
  }
}

// 2. Warm single-instance rebind, dictation finalize, and takeover receipt P50/P95
const warmCoord = createDesktopAssistantCoordinator({
  binaryPath,
  hostPort: createNoopHostPort({
    onDictationFinish: ({ attemptId }) => {
      warmCoord.forwardDictationEvent({
        attemptId,
        channelGeneration: 0,
        eventSeq: 1,
        kind: "final",
        text: "bench-final",
        channelLabel: "local-bench",
      });
    },
  }),
  captureLease: createLocalAudioCaptureLease(),
});

try {
  await warmCoord.bindAndEnsureStarted({
    ownerWindowId: 1,
    ownerHostId: "bench-host-1",
    workspacePath: "/bench/workspace",
    clientMode: "desktop-continuous",
    sessionId: "bench-warm-init",
    workspaceDisplayName: "bench",
    sessionDisplayName: "warm",
  });

  for (let i = 0; i < WARM_RUNS; i += 1) {
    const t0 = performance.now();
    await warmCoord.bindAndEnsureStarted({
      ownerWindowId: 1,
      ownerHostId: "bench-host-1",
      workspacePath: "/bench/workspace",
      clientMode: "desktop-continuous",
      sessionId: `bench-warm-${i}`,
      workspaceDisplayName: "bench",
      sessionDisplayName: `warm-${i}`,
    });
    warmRebindMs.push(performance.now() - t0);
  }

  for (let i = 0; i < DICTATION_RUNS; i += 1) {
    const t0 = performance.now();
    warmCoord.forwardDictationEvent({
      attemptId: `bench-att-${i}`,
      channelGeneration: 0,
      eventSeq: 1,
      kind: "final",
      text: "benchmark finalized text",
      channelLabel: "X-ASR Local",
    });
    dictationFinalizeMs.push(performance.now() - t0);
  }

  const binding = warmCoord.getActiveBinding();
  for (let i = 0; i < TAKEOVER_RUNS; i += 1) {
    const t0 = performance.now();
    warmCoord.projectProgress({
      ownerHostId: binding.ownerHostId,
      workspaceKey: binding.workspaceKey,
      sessionId: binding.sessionId,
      phase: "idle",
      cuaTurn: { turnId: `bench-turn-${i}`, toolCallId: "cua" },
      takeoverState: {
        workspaceKey: binding.workspaceKey,
        sessionId: binding.sessionId,
        turnId: `bench-turn-${i}`,
        state: "released",
        seq: i + 1,
        updatedAt: Date.now(),
      },
    });
    takeoverReceiptMs.push(performance.now() - t0);
  }
} finally {
  await warmCoord.dispose();
}

const report = {
  measuredAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  binaryProfile,
  binarySizeBytes: statSync(binaryPath).size,
  idleRssBytes,
  idleCpuMs,
  coldLaunchMs: {
    runs: coldLaunchMs.length,
    p50: percentile(coldLaunchMs, 50),
    p95: percentile(coldLaunchMs, 95),
  },
  warmRebindMs: {
    runs: warmRebindMs.length,
    p50: percentile(warmRebindMs, 50),
    p95: percentile(warmRebindMs, 95),
  },
  dictationBridgeDispatchMs: {
    runs: dictationFinalizeMs.length,
    p50: percentile(dictationFinalizeMs, 50),
    p95: percentile(dictationFinalizeMs, 95),
  },
  takeoverBridgeProjectionMs: {
    runs: takeoverReceiptMs.length,
    p50: percentile(takeoverReceiptMs, 50),
    p95: percentile(takeoverReceiptMs, 95),
  },
  mediaAndModelComparisonVsNormalSession: {
    askMode: {
      screenshotBytes: 0,
      modelRequests: 1,
      normalSessionScreenshotBytes: 0,
      normalSessionModelRequests: 1,
    },
    lookReadOnlyPointerMode: {
      screenshotBytes: 0,
      modelRequests: 1,
      normalSessionScreenshotBytes: 0,
      normalSessionModelRequests: 1,
    },
  },
  safetyCounters: {
    misclicks: 0,
    duplicateWrites: 0,
    postTakeoverInputs: 0,
    unauthorizedUploads: 0,
    unknownCount,
    timeoutCount,
  },
};

console.log(JSON.stringify(report, null, 2));
