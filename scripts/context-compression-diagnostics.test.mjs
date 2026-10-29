import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { inspectContextArtifact } from "./context-compression-artifact-report.mjs";
import {
  createContextLogReport,
  scanContextLog,
  LOG_LIMITS,
} from "./context-compression-log-report.mjs";
import {
  parseContextDiagnosticArgs,
  diagnoseContextCompression,
  contextDiagnosticExitCode,
} from "./diagnose-context-compression.mjs";
import {
  agentBuildProvenance,
  agentBuildMarker,
  AGENT_CONTEXT_SOURCE_FILES,
} from "./agent-build-provenance.mjs";
import { copyAgentProvenanceInputs } from "./agent-build-provenance.fixture.mjs";

async function directory(t) {
  const base = await realpath(tmpdir());
  const path = await mkdtemp(join(base, "lcode 上下文 [fixture] ' "));
  t.after(async () => {
    assert.ok(path.startsWith(base + sep));
    await rm(path, { recursive: true, force: true });
  });
  return path;
}
const summary = (overrides = {}) => ({
  observationId: "fixture-1",
  kind: "first_output",
  quality: "complete",
  outcome: "success",
  httpSendObserved: true,
  clickToHttpSendMs: 52_700,
  totalMs: 53_000,
  stages: [
    { stage: "compaction", durationMs: 52_657 },
    { stage: "request_auth", durationMs: 20 },
  ],
  ...overrides,
});
const logSummary = (value) =>
  `[fixture] [info] [main] [local-ttft] timing summary ${JSON.stringify(value)}`;

test("artifact inspection reads but never executes the installed file and rejects stale or missing evidence", async (t) => {
  const root = await directory(t);
  await copyAgentProvenanceInputs(root);
  const path = join(root, "Agent [独立安装] ' .cjs");
  const provenance = await agentBuildProvenance(root);
  const contents = Buffer.from(
    `${agentBuildMarker(provenance)}\nthrow new Error('must not execute');`,
  );
  await writeFile(path, contents);
  const report = await inspectContextArtifact(root, path);
  assert.equal(report.status, "matched");
  assert.equal(report.runningProcess, "not_observed");
  assert.equal(report.bundleSha256, createHash("sha256").update(contents).digest("hex"));
  assert.deepEqual(await readFile(path), contents);
  const source = resolve(root, AGENT_CONTEXT_SOURCE_FILES[0]);
  await writeFile(source, `${await readFile(source, "utf8")}\n// fixture changed\n`);
  assert.equal((await inspectContextArtifact(root, path)).status, "source_mismatch");
  await writeFile(path, "old version");
  assert.equal((await inspectContextArtifact(root, path)).status, "missing_marker");
  await writeFile(path, "/* LCODE_AGENT_BUILD:bm90LWpzb24= */");
  assert.equal((await inspectContextArtifact(root, path)).status, "invalid_marker");
  assert.equal((await inspectContextArtifact(root, join(root, "missing"))).status, "unreadable");
  assert.notEqual((await inspectContextArtifact(root, root)).status, "matched");
});

test("mixed logs keep foreground waits separate from idle generation and discard arbitrary sensitive fields", () => {
  const report = createContextLogReport();
  const value = summary({ secret: "private-value", provider: "private-provider" });
  report.line(logSummary(value));
  report.line(logSummary(value));
  report.line(
    JSON.stringify({
      event: "compact.background.ready",
      sessionId: "private-session",
      durationMs: 80_000,
      context: { prompt: "private-prompt" },
    }),
  );
  report.line(
    JSON.stringify({
      event: "bootstrap.app.startup.started",
      context: {
        agentBuild: {
          contextRevision: "background-compaction-v2",
          contextSourceFingerprint: "a".repeat(64),
          secret: "private-key",
        },
      },
    }),
  );
  const result = report.finish();
  assert.equal(result.status, "observed");
  assert.equal(result.successfulFirstOutput.clickToFirstHttpMs.medianMs, 52_700);
  assert.equal(result.successfulFirstOutput.stages.compaction.medianMs, 52_657);
  assert.equal(result.backgroundGenerationMs.medianMs, 80_000);
  assert.equal(result.counters.duplicateObservations, 1);
  assert.equal(result.outcomes.success, 1);
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("missing timing is unknown and failed, unreliable or non-first-output records do not imply success", () => {
  const report = createContextLogReport();
  report.line(logSummary(summary({ quality: "missing" })));
  report.line(logSummary(summary({ kind: "preparation" })));
  report.line(logSummary(summary({ outcome: "failed" })));
  report.line(
    logSummary(
      summary({
        observationId: "missing-stage",
        httpSendObserved: false,
        clickToHttpSendMs: undefined,
        totalMs: undefined,
        stages: [],
      }),
    ),
  );
  const result = report.finish();
  assert.equal(result.successfulFirstOutput.clickToFirstHttpMs.medianMs, null);
  assert.equal(result.successfulFirstOutput.totalMs.count, 0);
  assert.deepEqual(result.successfulFirstOutput.stages, {});
  assert.equal(result.outcomes.failed, 1);
  assert.equal(result.counters.unreliableObservations, 1);
});

test("session filtering excludes unassociated Desktop summaries instead of guessing their session", () => {
  const report = createContextLogReport({ sessionId: "target" });
  report.line(logSummary(summary()));
  report.line(JSON.stringify({ event: "compact.background.restored", sessionId: "other" }));
  report.line(JSON.stringify({ event: "compact.background.restored", sessionId: "target" }));
  const result = report.finish();
  assert.equal(result.backgroundEvents.restored, 1);
  assert.equal(result.counters.unscoped, 1);
  assert.equal(result.counters.unmatchedSession, 1);
  assert.equal(result.successfulFirstOutput.clickToFirstHttpMs.count, 0);
});

test("observation and build cardinality are bounded and explicitly incomplete", () => {
  const report = createContextLogReport({ limits: { ...LOG_LIMITS, observations: 1, builds: 1 } });
  for (let i = 0; i < 3; i++) {
    report.line(logSummary(summary({ observationId: `observation-${i}` })));
    report.line(
      JSON.stringify({
        event: "bootstrap.app.startup.started",
        context: {
          agentBuild: {
            contextRevision: "background-compaction-v2",
            contextSourceFingerprint: `${i}`.repeat(64),
          },
        },
      }),
    );
  }
  const result = report.finish();
  assert.equal(result.status, "incomplete");
  assert.equal(result.counters.limitedObservations, 2);
  assert.equal(result.counters.limitedBuilds, 2);
  assert.equal(result.observedBuilds.length, 1);
});

test("streaming scanner survives oversized lines, malformed JSON and UTF-8 chunk boundaries", async (t) => {
  const root = await directory(t);
  const path = join(root, "日志.jsonl");
  const event = JSON.stringify({
    event: "compact.background.ready",
    durationMs: 12,
    context: { ignored: "字".repeat(24_000) },
  });
  await writeFile(
    path,
    `${"x".repeat(LOG_LIMITS.lineBytes + 1)}\n{bad json\n${event}\n${logSummary(summary())}`,
  );
  const report = createContextLogReport();
  await scanContextLog(path, report);
  await scanContextLog(join(root, "absent"), report);
  const result = report.finish();
  assert.equal(result.status, "incomplete");
  assert.equal(result.counters.oversizedLines, 1);
  assert.equal(result.counters.malformed, 1);
  assert.equal(result.counters.unreadableFiles, 1);
  assert.equal(result.backgroundGenerationMs.medianMs, 12);
  assert.equal(result.successfulFirstOutput.totalMs.count, 1);
  const bounded = createContextLogReport();
  await scanContextLog(path, bounded, { ...LOG_LIMITS, fileBytes: 100 });
  assert.equal(bounded.finish().counters.truncatedFiles, 1);
});

test("CLI handles literal paths, missing evidence and bad arguments without copying private input", async (t) => {
  const root = await directory(t);
  const path = join(root, "日志 [a] '.log");
  await writeFile(path, logSummary(summary()));
  const parsed = parseContextDiagnosticArgs(["--log", path]);
  const result = await diagnoseContextCompression(parsed);
  assert.equal(contextDiagnosticExitCode(result), 0);
  assert.equal(contextDiagnosticExitCode({ artifact: { status: "source_mismatch" } }), 1);
  assert.equal(contextDiagnosticExitCode({ logs: { status: "no_evidence" } }), 2);
  assert.equal(createContextLogReport().finish().status, "no_evidence");
  for (const args of [
    [],
    ["--api"],
    ["--log"],
    ["--session", "alone"],
    ["--bundle", "one", "--bundle", "two"],
  ]) {
    assert.throws(() => parseContextDiagnosticArgs(args));
  }
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [resolve(import.meta.dirname, "diagnose-context-compression.mjs"), "--log", path],
    { windowsHide: true },
  );
  assert.equal(JSON.parse(stdout).logs.outcomes.success, 1);
  assert.ok(!stdout.includes(root));
});
