import { open } from "node:fs/promises";

export const LOG_LIMITS = Object.freeze({
  lineBytes: 1024 * 1024,
  fileBytes: 512 * 1024 * 1024,
  observations: 10_000,
  builds: 32,
});
const backgroundEvents = [
  "scheduled",
  "skipped",
  "started",
  "persisted",
  "ready",
  "restored",
  "activated",
  "cancelled",
  "failed",
  "unavailable",
];
const stages = new Set([
  "context",
  "hooks",
  "persistence",
  "compaction",
  "mcp",
  "tools",
  "request_assembly",
  "capability_exposure",
  "model_admission",
  "request_auth",
  "api_key",
  "adapter_prepare",
  "sdk_prepare",
  "network_prepare",
  "transport_dispatch",
  "http_send_wait",
  "http_send",
  "attempt",
  "retry_wait",
  "user_confirmation",
]);
const summaryMarker = "[local-ttft] timing summary ";
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const duration = (value) => Number.isFinite(value) && value >= 0;
const identity = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;

function stats(values) {
  if (!values.length) return { count: 0, medianMs: null, p95Ms: null, maxMs: null };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    maxMs: sorted.at(-1),
  };
}

/** 只聚合既有事实；不得将未观测阶段填零，也不按日志顺序拼接不同请求。 */
export function createContextLogReport({ sessionId, limits = LOG_LIMITS } = {}) {
  const counters = {
    parsed: 0,
    malformed: 0,
    oversizedLines: 0,
    truncatedFiles: 0,
    unreadableFiles: 0,
    unmatchedSession: 0,
    unscoped: 0,
    duplicateObservations: 0,
    unreliableObservations: 0,
    excludedObservations: 0,
    limitedObservations: 0,
    invalidObservations: 0,
    limitedBuilds: 0,
    limitedDurations: 0,
  };
  const background = Object.fromEntries(backgroundEvents.map((name) => [name, 0]));
  const builds = new Map();
  const seen = new Set();
  const click = [],
    firstOutput = [],
    generation = [];
  const stageValues = new Map();
  const outcomes = { success: 0, failed: 0, cancelled: 0, rejected: 0, interrupted: 0, other: 0 };
  let relevant = 0;
  function observe(record, summary = false) {
    if (!object(record)) return;
    if (sessionId && record.sessionId !== sessionId) {
      counters[record.sessionId === undefined ? "unscoped" : "unmatchedSession"]++;
      return;
    }
    const context = object(record.context) ? record.context : {};
    const event = record.event;
    if (event === "bootstrap.app.startup.started") {
      const build = context.agentBuild;
      if (
        object(build) &&
        /^[a-f0-9]{64}$/u.test(build.contextSourceFingerprint) &&
        typeof build.contextRevision === "string" &&
        /^[\w.-]{1,80}$/u.test(build.contextRevision)
      ) {
        relevant++;
        const key = `${build.contextRevision}:${build.contextSourceFingerprint}`;
        if (builds.has(key) || builds.size < limits.builds) {
          builds.set(key, {
            contextRevision: build.contextRevision,
            contextSourceFingerprint: build.contextSourceFingerprint,
          });
        } else counters.limitedBuilds++;
      }
    }
    const backgroundName =
      typeof event === "string" ? event.replace(/^compact\.background\./u, "") : "";
    if (
      backgroundEvents.includes(backgroundName) &&
      event === `compact.background.${backgroundName}`
    ) {
      relevant++;
      background[backgroundName]++;
      const ms = record.durationMs ?? context.durationMs;
      if (backgroundName === "ready" && duration(ms)) {
        if (generation.length < limits.observations) generation.push(ms);
        else counters.limitedDurations++;
      }
    }
    if (!summary) return;
    relevant++;
    if (record.kind !== "first_output") {
      counters.excludedObservations++;
      return;
    }
    if (!identity(record.observationId)) {
      counters.invalidObservations++;
      return;
    }
    if (record.quality !== "complete") {
      counters.unreliableObservations++;
      return;
    }
    const key = `${record.observationId}:${record.kind}`;
    if (seen.has(key)) {
      counters.duplicateObservations++;
      return;
    }
    if (seen.size >= limits.observations) {
      counters.limitedObservations++;
      return;
    }
    seen.add(key);
    const outcome = Object.hasOwn(outcomes, record.outcome) ? record.outcome : "other";
    outcomes[outcome]++;
    if (outcome !== "success") return;
    if (record.httpSendObserved === true && duration(record.clickToHttpSendMs))
      click.push(record.clickToHttpSendMs);
    if (duration(record.totalMs)) firstOutput.push(record.totalMs);
    // 一个汇总最多包含 64 个 detail；阶段可能嵌套，绝不求和充当总等待。
    if (Array.isArray(record.stages) && record.stages.length <= 64) {
      for (const detail of record.stages) {
        if (!object(detail) || !stages.has(detail.stage) || !duration(detail.durationMs)) continue;
        const values = stageValues.get(detail.stage) ?? [];
        if (values.length < limits.observations) values.push(detail.durationMs);
        else counters.limitedDurations++;
        stageValues.set(detail.stage, values);
      }
    } else if (record.stages !== undefined) counters.invalidObservations++;
  }
  function line(text) {
    if (!text.trim()) return;
    const marker = text.indexOf(summaryMarker);
    const summary = marker !== -1 && !text.trimStart().startsWith("{");
    const payload = summary ? text.slice(marker + summaryMarker.length) : text.trim();
    if (!summary && !payload.startsWith("{")) return;
    try {
      const record = JSON.parse(payload);
      counters.parsed++;
      observe(record, summary);
    } catch {
      counters.malformed++;
    }
  }
  return {
    counters,
    line,
    finish() {
      const incomplete = [
        "malformed",
        "oversizedLines",
        "truncatedFiles",
        "unreadableFiles",
        "limitedObservations",
        "invalidObservations",
        "limitedBuilds",
        "limitedDurations",
      ].some((name) => counters[name] > 0);
      return {
        status: incomplete ? "incomplete" : relevant ? "observed" : "no_evidence",
        counters,
        observedBuilds: [...builds.values()],
        backgroundEvents: background,
        backgroundGenerationMs: stats(generation),
        successfulFirstOutput: {
          clickToFirstHttpMs: stats(click),
          totalMs: stats(firstOutput),
          stages: Object.fromEntries(
            [...stageValues].map(([name, values]) => [name, stats(values)]),
          ),
        },
        outcomes,
        limitations: [
          "Recorded startups do not prove which process is running now.",
          "First HTTP may be a preparation request; this is not main-model TTFT.",
          "Stage durations overlap; missing observations are unknown, never zero.",
          "Background events are counts, not a cross-session lifecycle timeline.",
          "Session filtering excludes Desktop summaries that lack a sessionId.",
          "No semantic quality, provider cost, recall-rate or RSS conclusion.",
        ],
      };
    },
  };
}

/** 有界 byte framing 保留跨 chunk UTF-8；过长行丢弃到换行，不缓存整份日志。 */
export async function scanContextLog(path, report, limits = LOG_LIMITS) {
  let handle;
  try {
    handle = await open(path, "r");
    if (!(await handle.stat()).isFile()) throw new Error("not_regular_file");
    let pending = Buffer.alloc(0),
      dropping = false,
      total = 0;
    for await (const chunk of handle.createReadStream({
      highWaterMark: 64 * 1024,
      autoClose: false,
    })) {
      total += chunk.length;
      if (total > limits.fileBytes) {
        report.counters.truncatedFiles++;
        return;
      }
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(start, end);
        if (!dropping) {
          if (pending.length + part.length > limits.lineBytes) {
            report.counters.oversizedLines++;
            pending = Buffer.alloc(0);
            dropping = true;
          } else pending = Buffer.concat([pending, part]);
        }
        if (newline >= 0) {
          if (!dropping) report.line(pending.toString("utf8"));
          pending = Buffer.alloc(0);
          dropping = false;
        }
        start = end + 1;
      }
    }
    if (pending.length && !dropping) report.line(pending.toString("utf8"));
  } catch {
    report.counters.unreadableFiles++;
  } finally {
    await handle?.close();
  }
}
