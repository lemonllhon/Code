import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  prepareProjectMemoryStorage,
  readPreparedMemoryLocation,
  resolveProjectMemoryRoot,
} from "./projectMemoryStorage.js";

async function fixture(t: test.TestContext, workspaceIdentity?: string) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), "lcode-memory-preference-"));
  const workspacePath = join(parent, "project");
  await mkdir(workspacePath);
  const input = {
    workspacePath,
    cliStorageRoot: join(parent, "cli"),
    workspaceIdentity,
    storageLocation: "workspace" as const,
    storageRevision: 1,
  };
  const workspace = resolveProjectMemoryRoot(input);
  const profile = resolveProjectMemoryRoot({ ...input, storageLocation: "profile" });
  const block = { path: join(workspacePath, ".lcode"), code: "EPERM", active: true };
  // 仅在隔离进程内模拟指定目录拒绝 mkdir，管理员和不同平台的 chmod 语义不影响断言。
  const original = fs.mkdir;
  const mock = t.mock.method(fs, "mkdir", (async (path, options) => {
    if (block.active && path === block.path)
      throw Object.assign(new Error("fixture denied mkdir"), { code: block.code, path });
    return original(path, options);
  }) as typeof fs.mkdir);
  syncBuiltinESMExports();
  t.after(async () => {
    mock.mock.restore();
    syncBuiltinESMExports();
    await rm(parent, { recursive: true, force: true });
  });
  return {
    input,
    workspace,
    profile,
    block,
    marker: join(dirname(profile), "storage-location.json"),
  };
}

for (const code of ["EPERM", "EACCES", "EROFS"]) {
  test(`${code} falls back per identity, new sessions return once without duplicate imports`, async (t) => {
    const { input, workspace, profile, block } = await fixture(t, "local-project-a");
    block.code = code;
    assert.equal(await readPreparedMemoryLocation(input), undefined);
    const fallback = await prepareProjectMemoryStorage(input);
    assert.equal(fallback.effectiveLocation, "profile");
    assert.equal(fallback.rootDir, profile);
    assert.deepEqual(await readdir(input.workspacePath), []);
    await writeFile(join(profile, "MEMORY.md"), "fixture");
    await mkdir(join(profile, "nested"));
    await writeFile(join(profile, "nested", "note.md"), "new memory");
    assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 0);
    assert.equal(await readPreparedMemoryLocation(input), "profile");
    assert.equal(await readPreparedMemoryLocation({ ...input, storageRevision: 2 }), undefined);
    assert.equal(
      await readPreparedMemoryLocation({ ...input, workspaceIdentity: "other" }),
      undefined,
    );
    await assert.rejects(prepareProjectMemoryStorage({ ...input, storageLocation: "profile" }), {
      code: "revision_conflict",
    });
    block.active = false;
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "MEMORY.md"), "destination");
    const results = await Promise.all([
      prepareProjectMemoryStorage(input),
      prepareProjectMemoryStorage(input),
    ]);
    assert.ok(results.every((r) => r.rootDir === workspace));
    assert.equal(
      results.reduce((n, r) => n + r.copiedCount, 0),
      1,
    );
    assert.equal(
      results.reduce((n, r) => n + r.conflictCount, 0),
      1,
    );
    assert.equal(await readPreparedMemoryLocation(input), "workspace");
    assert.equal(await readFile(join(workspace, "MEMORY.md"), "utf8"), "destination");
    assert.equal(await readFile(join(profile, "MEMORY.md"), "utf8"), "fixture");
    assert.deepEqual(await readdir(workspace).then((files) => files.sort()), [
      "MEMORY.md",
      "nested",
    ]);
    await rm(join(workspace, "nested", "note.md"));
    assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 0);
    assert.deepEqual(await readdir(join(workspace, "nested")), []);
  });
}

test("a read-only project contributes readable topics once and recovery excludes stale profile files", async (t) => {
  const { input, workspace, profile, block } = await fixture(t);
  block.active = false;
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "stale.md"), "older copy");
  await prepareProjectMemoryStorage(input);
  await rm(join(workspace, "stale.md"));
  await writeFile(join(workspace, "current.md"), "current");
  block.path = join(dirname(workspace), "memory-state", "writer.lock");
  block.active = true;
  assert.equal((await prepareProjectMemoryStorage(input)).rootDir, profile);
  assert.equal(await readFile(join(profile, "current.md"), "utf8"), "current");
  await rm(join(profile, "current.md"));
  await writeFile(join(profile, "new.md"), "learned in fallback");
  assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 0);
  assert.deepEqual((await readdir(profile)).sort(), ["new.md", "stale.md"]);
  block.active = false;
  assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 1);
  assert.deepEqual((await readdir(workspace)).sort(), ["current.md", "new.md"]);
});

test("fallback does not weaken newer marker, opposite selection or unexpected IO errors", async (t) => {
  const { input, marker, block, profile } = await fixture(t);
  await prepareProjectMemoryStorage(input);
  const before = await readFile(marker, "utf8");
  assert.equal(
    (await prepareProjectMemoryStorage({ ...input, storageRevision: 0 })).rootDir,
    profile,
  );
  assert.equal(await readFile(marker, "utf8"), before);
  await assert.rejects(
    prepareProjectMemoryStorage({
      ...input,
      storageRevision: 0,
      previousStorageLocation: "profile",
    }),
    { code: "revision_conflict" },
  );
  block.code = "EIO";
  await assert.rejects(prepareProjectMemoryStorage(input), { code: "EIO" });
  block.code = "EPERM";
  const switched = await prepareProjectMemoryStorage({
    ...input,
    storageLocation: "profile",
    storageRevision: 2,
    previousStorageLocation: "workspace",
  });
  assert.equal(switched.rootDir, profile);
  assert.equal(switched.effectiveLocation, undefined);
});

test("profile permission failure cannot publish private memory inside the project", async (t) => {
  const { input, block } = await fixture(t);
  block.path = input.cliStorageRoot;
  await assert.rejects(prepareProjectMemoryStorage({ ...input, storageLocation: "profile" }), {
    code: "EPERM",
  });
  assert.deepEqual(await readdir(input.workspacePath), []);
});

test("previously imported topics cannot come back after a rename or deletion while recovering", async (t) => {
  const { workspace, profile, input, block } = await fixture(t);
  block.active = false;
  await prepareProjectMemoryStorage(input);
  await writeFile(join(workspace, "old.md"), "renamed");
  await writeFile(join(workspace, "discard.md"), "deleted");
  block.path = join(dirname(workspace), "memory-state", "writer.lock");
  block.active = true;
  assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 2);
  assert.deepEqual((await readdir(profile)).sort(), ["discard.md", "old.md"]);
  block.active = false;
  await fs.rename(join(workspace, "old.md"), join(workspace, "renamed.md"));
  await rm(join(workspace, "discard.md"));
  await writeFile(join(profile, "same-text.md"), "renamed");
  await writeFile(join(profile, "fresh.md"), "new");
  assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 1);
  assert.deepEqual((await readdir(workspace)).sort(), ["fresh.md", "renamed.md"]);
});

function denyProjectRead(t: test.TestContext, workspace: string) {
  const original = fs.opendir;
  const mock = t.mock.method(fs, "opendir", async (...args: Parameters<typeof original>) => {
    if (args[0] === workspace)
      throw Object.assign(new Error("denied"), { code: "EACCES", path: workspace });
    return original(...args);
  });
  syncBuiltinESMExports();
  const restore = () => {
    mock.mock.restore();
    syncBuiltinESMExports();
  };
  t.after(restore);
  return restore;
}

for (const location of ["workspace", "profile"] as const) {
  test(`a temporarily unreadable workspace remains pending until its first stable import to ${location}`, async (t) => {
    const { workspace, profile, input, block } = await fixture(t);
    block.active = false;
    await prepareProjectMemoryStorage(input);
    await writeFile(join(workspace, "existing.md"), "project history");
    const selection = {
      ...input,
      storageLocation: location,
      storageRevision: location === "profile" ? 2 : 1,
    };
    const allowRead = denyProjectRead(t, workspace);
    block.path = join(dirname(workspace), "memory-state", "writer.lock");
    block.active = true;
    assert.equal((await prepareProjectMemoryStorage(selection)).rootDir, profile);
    assert.deepEqual(await readdir(profile), []);
    allowRead();
    assert.equal((await prepareProjectMemoryStorage(selection)).copiedCount, 1);
    assert.equal(await readFile(join(profile, "existing.md"), "utf8"), "project history");
    await rm(join(profile, "existing.md"));
    assert.equal((await prepareProjectMemoryStorage(selection)).copiedCount, 0);
    assert.deepEqual(await readdir(profile), []);
  });
}

test("switching to profile while a project is unreadable retains the pending import", async (t) => {
  const { workspace, profile, input, block } = await fixture(t);
  block.active = false;
  await prepareProjectMemoryStorage(input);
  await writeFile(join(workspace, "existing.md"), "project history");
  block.path = join(dirname(workspace), "memory-state", "writer.lock");
  block.active = true;
  const allowRead = denyProjectRead(t, workspace);
  assert.equal((await prepareProjectMemoryStorage(input)).rootDir, profile);
  const local = { ...input, storageLocation: "profile" as const, storageRevision: 2 };
  await prepareProjectMemoryStorage({ ...local, previousStorageLocation: "workspace" });
  await writeFile(join(profile, "learned.md"), "new local memory");
  allowRead();
  assert.equal((await prepareProjectMemoryStorage(local)).copiedCount, 1);
  assert.equal(await readFile(join(profile, "existing.md"), "utf8"), "project history");
});

test("returning to the project while an import is pending includes new local memory", async (t) => {
  const { workspace, profile, input, block } = await fixture(t);
  block.active = false;
  await prepareProjectMemoryStorage(input);
  const allowRead = denyProjectRead(t, workspace);
  await prepareProjectMemoryStorage({ ...input, storageLocation: "profile", storageRevision: 2 });
  await writeFile(join(profile, "learned.md"), "new local memory");
  allowRead();
  const recovered = await prepareProjectMemoryStorage({
    ...input,
    storageRevision: 3,
    previousStorageLocation: "profile",
  });
  assert.equal(recovered.copiedCount, 1);
  assert.equal(await readFile(join(workspace, "learned.md"), "utf8"), "new local memory");
});

test("an explicit switch reuses identical content stored under a different name", async (t) => {
  const { workspace, profile, input, block } = await fixture(t);
  block.active = false;
  await prepareProjectMemoryStorage({ ...input, storageLocation: "profile" });
  await writeFile(join(profile, "topic.md"), "same");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "renamed.md"), "same");
  const result = await prepareProjectMemoryStorage({
    ...input,
    previousStorageLocation: "profile",
    storageRevision: 2,
  });
  assert.equal(result.copiedCount, 0);
  assert.deepEqual(await readdir(workspace), ["renamed.md"]);
  assert.deepEqual(await readdir(profile), ["topic.md"]);
});

test("automatic copies reuse identical topics, preserve referenced paths and never coalesce an index", async (t) => {
  const { workspace, profile, input, block } = await fixture(t);
  await prepareProjectMemoryStorage(input);
  await writeFile(join(profile, "topic.md"), "same");
  await writeFile(join(profile, "alias.md"), "same");
  await writeFile(join(profile, "a-copy.md"), "unique");
  await writeFile(join(profile, "z-linked.md"), "unique");
  await writeFile(join(profile, "linked.md"), "linked");
  const index = "[ref](linked.md) [topic](z-linked.md)";
  await writeFile(join(profile, "MEMORY.md"), index);
  block.active = false;
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "original.md"), "same");
  await writeFile(join(workspace, "other.md"), "linked");
  await writeFile(join(workspace, "index-copy.md"), index);
  assert.equal((await prepareProjectMemoryStorage(input)).copiedCount, 3);
  assert.deepEqual((await readdir(workspace)).sort(), [
    "MEMORY.md",
    "index-copy.md",
    "linked.md",
    "original.md",
    "other.md",
    "z-linked.md",
  ]);
});

test("a writable control directory does not imply the existing memory directory is writable", async (t) => {
  const { workspace, profile, block, input } = await fixture(t);
  block.active = false;
  await prepareProjectMemoryStorage(input);
  const original = fs.open;
  const mock = t.mock.method(fs, "open", async (...args: Parameters<typeof original>) => {
    if (dirname(String(args[0])) === workspace && args[1] === "wx")
      throw Object.assign(new Error("denied"), { code: "EACCES", path: args[0] });
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal((await prepareProjectMemoryStorage(input)).rootDir, profile);
  assert.deepEqual(await readdir(workspace), []);
  assert.deepEqual(await readdir(profile), []);
});

test("invalid recovery metadata cannot redirect an existing memory location", async (t) => {
  const { marker, input, block } = await fixture(t);
  await prepareProjectMemoryStorage(input);
  const frozen = JSON.parse(await readFile(marker, "utf8"));
  block.active = false;
  for (const patch of [
    { fallbackBaseline: ["bad"] },
    { pendingRead: false },
    { location: "profile" },
    { storageRevision: -1 },
    { workspaceKey: "other" },
    { extra: "field" },
  ]) {
    await writeFile(marker, JSON.stringify({ ...frozen, ...patch }));
    await assert.rejects(readPreparedMemoryLocation(input), { code: "invalid_marker" });
    await assert.rejects(prepareProjectMemoryStorage(input), { code: "invalid_marker" });
  }
  assert.deepEqual(await readdir(input.workspacePath), []);
});
