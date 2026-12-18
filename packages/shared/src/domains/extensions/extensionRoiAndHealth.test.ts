import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSkillUsageRoi,
  derivePassiveModelHealth,
  estimateSkillPromptTokens,
  evaluateIdleMcpServers,
  extractMcpServerNameFromTool,
  extractSkillSignalsFromToolCall,
} from "./extensionRoiAndHealth.js";

test("extractSkillSignalsFromToolCall separates explicit Skill calls from inferred SKILL.md reads", () => {
  assert.deepEqual(extractSkillSignalsFromToolCall("Skill", { skill: "code-review" }), [
    { name: "code-review", signal: "explicit" },
  ]);
  assert.deepEqual(
    extractSkillSignalsFromToolCall("Read", {
      file_path: "/repo/.agents/skills/error-handling/SKILL.md",
    }),
    [{ name: "error-handling", signal: "inferred" }],
  );
  assert.deepEqual(
    extractSkillSignalsFromToolCall("Bash", {
      command: "sed -n 1,40p /repo/.agents/skills/test-reliability/SKILL.md",
    }),
    [{ name: "test-reliability", signal: "inferred" }],
  );
  // Rejects shell redirection / write commands
  assert.deepEqual(
    extractSkillSignalsFromToolCall("Bash", {
      command: "cat /repo/.agents/skills/test-reliability/SKILL.md > /tmp/out",
    }),
    [],
  );
});

test("estimateSkillPromptTokens and buildSkillUsageRoi measure auto prompt cost and zero-use auto skills", () => {
  const autoTokens = estimateSkillPromptTokens({
    name: "architecture-governance",
    description: "Check module and layer boundaries for every code change",
    mode: "auto",
    enabled: true,
  });
  assert.ok(autoTokens > 5);
  assert.equal(
    estimateSkillPromptTokens({
      name: "architecture-governance",
      description: "Check module and layer boundaries",
      mode: "manual",
      enabled: true,
    }),
    0,
  );
  const idleRoi = buildSkillUsageRoi(
    { name: "unused-skill", description: "Never invoked", mode: "auto", enabled: true },
    undefined,
  );
  assert.equal(idleRoi.isZeroUseAuto, true);
  assert.equal(idleRoi.totalCalls, 0);
  assert.ok(idleRoi.promptTokenCost > 0);
});

test("derivePassiveModelHealth derives zero-token passive health strictly from real request outcomes", () => {
  const now = 1_780_000_000_000;
  // No calls & no cooldown -> unknown (UI hides dot completely)
  assert.equal(derivePassiveModelHealth({ nowMs: now }).status, "unknown");
  // Healthy traffic
  const healthy = derivePassiveModelHealth({
    group: {
      requestCount: 10,
      successCount: 10,
      errorCount: 0,
      retryCount: 0,
      avgTimeToFirstTokenMs: 420,
    },
    nowMs: now,
  });
  assert.equal(healthy.status, "healthy");
  assert.equal(healthy.avgTtftMs, 420);
  // Rate limited / cooldown -> degraded
  const degraded = derivePassiveModelHealth({
    group: {
      requestCount: 5,
      successCount: 4,
      errorCount: 1,
      retryCount: 1,
      avgTimeToFirstTokenMs: 900,
    },
    recentRequests: [
      {
        status: "error",
        errorCode: "rate_limited",
        startedAt: now - 1000,
        timeToFirstTokenMs: null,
      },
    ],
    nowMs: now,
  });
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.rateLimitedCount, 1);
  // Consecutive failures -> unhealthy
  const unhealthy = derivePassiveModelHealth({
    group: {
      requestCount: 4,
      successCount: 1,
      errorCount: 3,
      retryCount: 0,
      avgTimeToFirstTokenMs: null,
    },
    recentRequests: [
      {
        status: "error",
        errorCode: "request_failed",
        startedAt: now - 100,
        timeToFirstTokenMs: null,
      },
      {
        status: "error",
        errorCode: "request_failed",
        startedAt: now - 200,
        timeToFirstTokenMs: null,
      },
      {
        status: "error",
        errorCode: "request_failed",
        startedAt: now - 300,
        timeToFirstTokenMs: null,
      },
      { status: "completed", errorCode: null, startedAt: now - 400, timeToFirstTokenMs: 300 },
    ],
    nowMs: now,
  });
  assert.equal(unhealthy.status, "unhealthy");
});

test("evaluateIdleMcpServers respects 30-day threshold, enabled state, and first-seen watermark", () => {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  assert.equal(extractMcpServerNameFromTool("mcp__github__list_prs"), "github");
  assert.equal(extractMcpServerNameFromTool("Bash"), null);

  const idle = evaluateIdleMcpServers({
    servers: [
      { id: "1", name: "old-idle", enabled: true },
      { id: "2", name: "fresh-added", enabled: true },
      { id: "3", name: "recent-used", enabled: true },
      { id: "4", name: "already-off", enabled: false },
    ],
    usageByServer: new Map([
      ["old-idle", { serverName: "old-idle", callCount30d: 0, lastCalledAt: now - 45 * day }],
      ["recent-used", { serverName: "recent-used", callCount30d: 3, lastCalledAt: now - 2 * day }],
      ["already-off", { serverName: "already-off", callCount30d: 0, lastCalledAt: now - 60 * day }],
    ]),
    firstSeenAtByServer: new Map([
      ["old-idle", now - 60 * day],
      ["fresh-added", now - 3 * day],
      ["recent-used", now - 60 * day],
      ["already-off", now - 60 * day],
    ]),
    nowMs: now,
  });
  assert.deepEqual(
    idle.map((e) => ({ name: e.name, idleDays: e.idleDays })),
    [{ name: "old-idle", idleDays: 45 }],
  );
});
