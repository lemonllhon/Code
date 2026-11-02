import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteSessionStore } from "../session-store.js";

test("persisted child directory filters parent and workspace, retaining archived execution history", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "session-parent-"));
  const store = createSqliteSessionStore({ dbPath: join(directory, "fixture.sqlite") });
  t.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const [id, parentID, workspaceID] of [
    ["root", undefined, "one"],
    ["child", "root", "one"],
    ["other-parent", "other", "one"],
    ["other-identity", "root", "two"],
  ]) {
    await store.createSession({
      id,
      parentID,
      workspaceID,
      projectID: "fixture",
      slug: id!,
      directory: "/fixture",
      title: "fixture",
      version: "test",
      taskType: "workflow_child",
    } as never);
  }
  await store.updateSession({ id: "child" as never, timeArchived: 1 });
  assert.deepEqual(
    (
      await store.listSessions({
        parentID: "root" as never,
        workspaceID: "one" as never,
        includeArchived: true,
      })
    ).map((s) => s.id),
    ["child"],
  );
});
