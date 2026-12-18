import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  attachSkillRoiMetrics,
  evaluateHostIdleMcpServers,
  readMcpUsageFromSqlite,
  readSkillUsageSignalsFromSqlite,
} from "./extensionUsageLedger.js";

const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

test("extensionUsageLedger reads Skill ROI and 30-day idle MCP usage from read-only SQLite", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ext-roi-"));
  const dbPath = join(dir, "db.sqlite");
  const seenPath = join(dir, "mcp-seen.json");
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table part (
      id text primary key,
      message_id text not null,
      session_id text not null,
      time_created integer not null,
      time_updated integer not null,
      data text not null
    );
    create table tool_usage (
      id text primary key,
      session_id text not null,
      tool_call_id text not null,
      tool_name text not null,
      status text not null,
      started_at integer not null
    );
  `);
  const insPart = db.prepare(
    "insert into part(id, message_id, session_id, time_created, time_updated, data) values(?, 'm1', 's1', ?, ?, ?)",
  );
  insPart.run(
    "p1",
    now - 2 * day,
    now - 2 * day,
    JSON.stringify({ type: "tool", tool: "Skill", state: { input: { skill: "code-review" } } }),
  );
  insPart.run(
    "p2",
    now - 3 * day,
    now - 3 * day,
    JSON.stringify({
      type: "tool",
      tool: "Read",
      state: { input: { file_path: "/repo/.agents/skills/code-review/SKILL.md" } },
    }),
  );
  const insTool = db.prepare(
    "insert into tool_usage(id, session_id, tool_call_id, tool_name, status, started_at) values(?, 's1', ?, ?, 'completed', ?)",
  );
  insTool.run("t1", "c1", "mcp__stale-srv__ping", now - 40 * day);
  insTool.run("t2", "c2", "mcp__active-srv__query", now - 2 * day);
  db.close();

  const skillSignals = readSkillUsageSignalsFromSqlite(dbPath, now, 30);
  assert.equal(skillSignals.get("code-review")?.explicitCalls, 1);
  assert.equal(skillSignals.get("code-review")?.inferredReadCalls, 1);

  const enriched = attachSkillRoiMetrics(
    [
      {
        id: "1",
        name: "code-review",
        description: "Review diffs carefully",
        body: "",
        path: "/repo/.agents/skills/code-review/SKILL.md",
        scope: "workspace",
        enabled: true,
        mode: "auto",
      },
      {
        id: "2",
        name: "unused-skill",
        description: "Never used in 30 days",
        body: "",
        path: "/repo/.agents/skills/unused-skill/SKILL.md",
        scope: "workspace",
        enabled: true,
        mode: "auto",
      },
    ],
    dbPath,
    now,
  );
  assert.equal(enriched[0]?.roi?.totalCalls, 2);
  assert.equal(enriched[0]?.roi?.isZeroUseAuto, false);
  assert.equal(enriched[1]?.roi?.totalCalls, 0);
  assert.equal(enriched[1]?.roi?.isZeroUseAuto, true);

  const mcpUsage = readMcpUsageFromSqlite(dbPath, now, 30);
  assert.equal(mcpUsage.get("active-srv")?.callCount30d, 1);
  assert.equal(mcpUsage.get("stale-srv")?.callCount30d, 0);

  // First observation seeds watermark at `now - 40d` -> stale-srv is idle 40d, new-srv is not
  await evaluateHostIdleMcpServers([{ id: "a", name: "stale-srv", enabled: true }], {
    dbPath,
    seenFilePath: seenPath,
    nowMs: now - 40 * day,
  });
  const idle = await evaluateHostIdleMcpServers(
    [
      { id: "a", name: "stale-srv", enabled: true },
      { id: "b", name: "active-srv", enabled: true },
      { id: "c", name: "brand-new", enabled: true },
    ],
    { dbPath, seenFilePath: seenPath, nowMs: now },
  );
  assert.deepEqual(
    idle.map((e) => e.name),
    ["stale-srv"],
  );
});
