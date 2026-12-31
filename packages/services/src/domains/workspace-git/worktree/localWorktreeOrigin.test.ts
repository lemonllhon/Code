import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readLocalWorktreeOrigin } from "./node.js";

test("desktop launch resolves only a ready local worktree from the existing private store", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-lookup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const id = "a".repeat(32);
  const checkoutPath = join(dir, "checkouts", id);
  const workspacePath = join(checkoutPath, "package");
  const origin = join(dir, "source", "package");
  await mkdir(join(dir, "bindings"));
  await mkdir(workspacePath, { recursive: true });
  const binding = {
    id,
    taskId: "fixture",
    requestId: "fixture",
    originalWorkspacePath: origin,
    workspacePath,
    repositoryRoot: join(dir, "source"),
    checkoutPath,
    commonDirectory: join(dir, "source", ".git"),
    branch: "topic",
    targetBranch: "main",
    baseCommit: "b".repeat(40),
    sourceFolderPaths: [],
    status: "ready",
    createdAt: "today",
    updatedAt: "today",
  };
  const save = async (overrides: object) =>
    writeFile(join(dir, "bindings", id + ".json"), JSON.stringify({ ...binding, ...overrides }));
  assert.equal(await readLocalWorktreeOrigin(dir, workspacePath), null);
  await save({});
  assert.equal(await readLocalWorktreeOrigin(dir, workspacePath), origin);
  assert.equal(await readLocalWorktreeOrigin(dir, checkoutPath), null);
  for (const overrides of [
    { originalWorkspaceIdentity: "remote:test" },
    { workspaceIdentity: "remote:test" },
    { status: "archived" },
    { status: "deleting" },
    { status: "preparing" },
  ]) {
    await save(overrides);
    assert.equal(await readLocalWorktreeOrigin(dir, workspacePath), null);
  }
});
