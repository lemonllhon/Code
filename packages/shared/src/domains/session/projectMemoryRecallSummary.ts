export interface ProjectMemoryRecallDailyBucket {
  day: string;
  turns: number;
  injected: number;
}

export interface ProjectMemoryFileRecallStat {
  fileName: string;
  recalls7d: number;
  recalls30d: number;
  lastRecalledAt?: number;
}

export interface ProjectMemoryRecallSummary {
  recallTurns7d: number;
  recallTurns30d: number;
  injectedCount7d: number;
  injectedCount30d: number;
  verifiedPassed7d: number;
  verifiedFailed7d: number;
  feedbackRelevant30d: number;
  feedbackNegative30d: number;
  dailyRecalls7d: ProjectMemoryRecallDailyBucket[];
  perFile: Record<string, ProjectMemoryFileRecallStat>;
}

export interface MemoryEffectsRawLedger {
  turns?: ReadonlyArray<{
    observedAt: number;
    verification?: "passed" | "failed" | "unknown";
    entries?: ReadonlyArray<{ fileName: string }>;
  }>;
  feedback?: ReadonlyArray<{
    feedback: "relevant" | "irrelevant" | "correction";
    recordedAt: number;
  }>;
  verifications?: ReadonlyArray<{
    verification: "passed" | "failed" | "unknown";
    recordedAt: number;
  }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayKeyLocal(timestampMs: number): string {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function emptyMemoryRecallSummary(nowMs = Date.now()): ProjectMemoryRecallSummary {
  const dailyRecalls7d: ProjectMemoryRecallDailyBucket[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    dailyRecalls7d.push({ day: dayKeyLocal(nowMs - offset * DAY_MS), turns: 0, injected: 0 });
  }
  return {
    recallTurns7d: 0,
    recallTurns30d: 0,
    injectedCount7d: 0,
    injectedCount30d: 0,
    verifiedPassed7d: 0,
    verifiedFailed7d: 0,
    feedbackRelevant30d: 0,
    feedbackNegative30d: 0,
    dailyRecalls7d,
    perFile: {},
  };
}

export function summarizeMemoryRecallEffects(
  ledger: MemoryEffectsRawLedger | null | undefined,
  nowMs = Date.now(),
): ProjectMemoryRecallSummary {
  const summary = emptyMemoryRecallSummary(nowMs);
  if (!ledger) return summary;
  const cutoff7d = nowMs - 7 * DAY_MS;
  const cutoff30d = nowMs - 30 * DAY_MS;
  const bucketMap = new Map(summary.dailyRecalls7d.map((bucket) => [bucket.day, bucket]));

  for (const turn of ledger.turns ?? []) {
    if (!Number.isFinite(turn.observedAt) || turn.observedAt > nowMs + DAY_MS) continue;
    const entries = turn.entries ?? [];
    if (turn.observedAt >= cutoff30d) {
      summary.recallTurns30d += 1;
      summary.injectedCount30d += entries.length;
    }
    if (turn.observedAt >= cutoff7d) {
      summary.recallTurns7d += 1;
      summary.injectedCount7d += entries.length;
      if (turn.verification === "passed") summary.verifiedPassed7d += 1;
      else if (turn.verification === "failed") summary.verifiedFailed7d += 1;
      const bucket = bucketMap.get(dayKeyLocal(turn.observedAt));
      if (bucket) {
        bucket.turns += 1;
        bucket.injected += entries.length;
      }
    }
    for (const entry of entries) {
      if (!entry.fileName) continue;
      const existing = summary.perFile[entry.fileName] ?? {
        fileName: entry.fileName,
        recalls7d: 0,
        recalls30d: 0,
      };
      if (turn.observedAt >= cutoff30d) existing.recalls30d += 1;
      if (turn.observedAt >= cutoff7d) existing.recalls7d += 1;
      if (!existing.lastRecalledAt || turn.observedAt > existing.lastRecalledAt) {
        existing.lastRecalledAt = turn.observedAt;
      }
      summary.perFile[entry.fileName] = existing;
    }
  }

  for (const item of ledger.feedback ?? []) {
    if (
      !Number.isFinite(item.recordedAt) ||
      item.recordedAt < cutoff30d ||
      item.recordedAt > nowMs + DAY_MS
    ) {
      continue;
    }
    if (item.feedback === "relevant") summary.feedbackRelevant30d += 1;
    else summary.feedbackNegative30d += 1;
  }

  return summary;
}
