import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runSqliteSessionMigrations } from "./migration-runner.js";
import { SQLITE_MIGRATIONS } from "./migrations.js";

const legacyHead = "0029_part_text_history_index";
const migrationId = "0030_workflow_event_index_dedup";
const redundant = "workflow_event_run_sequence_idx";
const ordered = "select * from workflow_event where run_id = ? order by sequence asc";

function initializeLegacy(db: DatabaseSync) {
  db.exec(`pragma foreign_keys = on;
    create table schema_migration (
      id text primary key, checksum text not null, app_version text, time_applied integer not null
    )`);
  const record = db.prepare("insert into schema_migration values (?, ?, ?, 1)");
  for (const migration of SQLITE_MIGRATIONS) {
    db.exec(migration.sql);
    record.run(migration.id, createHash("sha256").update(migration.sql.trim()).digest("hex"), migration.appVersion);
    if (migration.id === legacyHead) return;
  }
  assert.fail("missing legacy migration boundary");
}

function seed(db: DatabaseSync) {
  db.exec(`insert into workflow_run
    (id, name, cwd, script_hash, status, time_created, time_updated) values
    ('r1', 'example', '.', 'fixture', 'running', 1, 1),
    ('r2', 'example', '.', 'fixture', 'running', 1, 1)`);
  const insert = db.prepare(`insert into workflow_event
    (id, run_id, sequence, type, payload_json, time_created) values (?, ?, ?, 'activity', '{}', 1)`);
  insert.run("second", "r1", 2);
  insert.run("first", "r1", 1);
  insert.run("other", "r2", 1);
}

for (const mode of ["fresh", "upgrade"] as const) {
  test(`0030 preserves workflow event constraints and ordered reads: ${mode}`, (t) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const indexes = () => db.prepare("pragma index_list(workflow_event)").all();
    if (mode === "upgrade") {
      initializeLegacy(db);
      assert.ok(indexes().some((i) => i.name === redundant && i.unique === 0));
      seed(db);
    }
    const before = mode === "upgrade" ? db.prepare(ordered).all("r1") : undefined;
    runSqliteSessionMigrations(db, ":memory:");
    assert.ok(!indexes().some((i) => i.name === redundant), "redundant event index still present");
    assert.ok(db.prepare("select id from schema_migration where id = ?").get(migrationId));
    if (before) assert.deepEqual(db.prepare(ordered).all("r1"), before);
    else seed(db);

    const constraint = indexes().find((i) => i.origin === "u" && i.unique === 1 &&
      db.prepare("select name from pragma_index_info(?) order by seqno").all(i.name)
        .map((col) => col.name).join(",") === "run_id,sequence");
    assert.ok(constraint);
    const plan = db.prepare("explain query plan " + ordered).all("r1")
      .map((row) => String(row.detail)).join("\n");
    assert.match(plan, /SEARCH workflow_event/);
    assert.ok(plan.includes(String(constraint.name)), plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/i);
    assert.deepEqual(db.prepare(ordered).all("r1").map((row) => row.id), ["first", "second"]);
    assert.deepEqual(db.prepare(ordered).all("r2").map((row) => row.id), ["other"]);
    assert.throws(() => db.exec(`insert into workflow_event (id, run_id, sequence, type, time_created)
      values ('duplicate', 'r1', 1, 'activity', 1)`), { errcode: 2067 });
  });
}
