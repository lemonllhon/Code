import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runTasksDatabaseMigrations, areTasksDatabaseMigrationsApplied } from "./migrations.js";

test("startup restores a previously deferred unique index after legacy tasks finish", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  runTasksDatabaseMigrations(db);
  db.exec("DROP INDEX idx_off_peak_bound_active");
  const insert = db.prepare(
    "INSERT INTO off_peak_tasks (off_peak_task_id,session_id,prompt,permission_mode,workspace_key,workspace_path,status,queued_at,created_at,updated_at) VALUES (?,'session','x','build','workspace','workspace','queued',0,0,0)",
  );
  insert.run("first");
  insert.run("second");
  runTasksDatabaseMigrations(db);
  assert.equal(db.prepare("select count(*) as count from off_peak_tasks").get()?.count, 2);
  db.exec("update off_peak_tasks set status='completed' where off_peak_task_id='first'");
  assert.equal(areTasksDatabaseMigrationsApplied(db), false);
  runTasksDatabaseMigrations(db);
  assert.equal(areTasksDatabaseMigrationsApplied(db), true);
  assert.throws(() => insert.run("third"), /UNIQUE/);
});
