import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, rename, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { symlink } from "node:fs/promises";
import { createGitService } from "./gitService.js";
import { createGitCliRepo } from "./repo/gitCliRepo.js";
import {
  createGitCommandProvider,
  type GitCommandProvider,
} from "./providers/gitCommandProvider.js";

const exec = promisify(execFile);
async function fixture(t: import("node:test").TestContext) {
  const root = await mkdtemp(join(tmpdir(), "git-fingerprint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", ["-C", root, ...args], { windowsHide: true });
  await git("init", "--quiet");
  await git("config", "core.excludesfile", join(root, ".git", "no-excludes"));
  await git("config", "user.name", "Fixture");
  await git("config", "user.email", "fixture@example.invalid");
  await git("config", "core.autocrlf", "false");
  const calls: string[][] = [],
    delegate = createGitCommandProvider();
  const command: GitCommandProvider = {
    ...delegate,
    run: (options) => {
      calls.push(options.args);
      return delegate.run(options);
    },
  };
  const repo = createGitCliRepo({ commandProvider: command });
  const service = createGitService({ repo, commandProvider: command });
  return { root, git, calls, repo, service };
}

test("105 dirty files are hashed with batch Git reads and zero per-file diff/blob processes", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 105; i++) await writeFile(join(f.root, `${i}.txt`), "base\n");
  await f.git("add", ".");
  await f.git("commit", "-qm", "base");
  for (let i = 0; i < 105; i++) await writeFile(join(f.root, `${i}.txt`), "dirty\n");
  f.calls.length = 0;
  const first = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(first.status, "available");
  if (first.status !== "available") return;
  assert.equal(first.entries.length, 105);
  assert.equal(f.calls.filter((args) => args.includes("show")).length, 0);
  assert.equal(f.calls.filter((args) => args.includes("--binary")).length, 0);
  assert.ok(f.calls.length < 20, `Git processes: ${f.calls.length}`);
  await writeFile(join(f.root, "3.txt"), "equal\n");
  const second = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(second.status, "available");
  if (second.status !== "available") return;
  assert.deepEqual(
    second.entries
      .filter(
        (entry) =>
          first.entries.find((old) => old.path === entry.path)?.fingerprint !== entry.fingerprint,
      )
      .map((entry) => entry.repoRelativePath),
    ["3.txt"],
  );
});

test("batch and legacy changed-path sets agree for staged/unstaged, rename, deletion, binary, CRLF and revert", async (t) => {
  const f = await fixture(t);
  for (const path of [
    "keep.txt",
    "edit.txt",
    "stage.txt",
    "remove.txt",
    "rename.txt",
    "revert.txt",
    "crlf.txt",
  ])
    await writeFile(join(f.root, path), "base\n");
  await writeFile(join(f.root, "binary.bin"), Buffer.from([0, 1, 2]));
  await f.git("add", ".");
  await f.git("commit", "-qm", "base");
  for (const path of ["keep.txt", "edit.txt", "stage.txt", "revert.txt"])
    await writeFile(join(f.root, path), "dirty\n");
  await f.git("add", "stage.txt");
  const capture = async () => {
    f.repo.invalidate(f.root);
    const refreshed = await f.service.refresh({ workspacePath: f.root });
    const legacy = new Map();
    for (const file of [...refreshed.unstagedChanges, ...refreshed.stagedChanges]) {
      const diff = await f.service.getDiff({
        workspacePath: f.root,
        path: file.path,
        sourceId: file.isStaged ? "staged" : "unstaged",
      });
      legacy.set(JSON.stringify([file.section, file.repoRelativePath]), {
        path: file.path,
        fingerprint: JSON.stringify([
          file.kind,
          file.added,
          file.removed,
          file.isUntracked,
          file.isConflicted,
          diff.availability,
          diff.patch,
          diff.afterContent,
        ]),
      });
    }
    const batchResult = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
    assert.equal(batchResult.status, "available");
    if (batchResult.status !== "available") throw new Error("unavailable");
    const batch = new Map(
      batchResult.entries.map((entry) => [
        JSON.stringify([entry.section, entry.repoRelativePath]),
        entry,
      ]),
    );
    return { legacy, batch };
  };
  const before = await capture();
  await writeFile(join(f.root, "edit.txt"), "equal\n");
  await writeFile(join(f.root, "stage.txt"), "mixed\n");
  await f.git("add", "stage.txt");
  await writeFile(join(f.root, "stage.txt"), "after\n");
  await rm(join(f.root, "remove.txt"));
  await rename(join(f.root, "rename.txt"), join(f.root, "renamed.txt"));
  await f.git("add", "rename.txt", "renamed.txt");
  await writeFile(join(f.root, "revert.txt"), "base\n");
  await writeFile(join(f.root, "crlf.txt"), "changed\r\n");
  await writeFile(join(f.root, "binary.bin"), Buffer.from([0, 9, 2]));
  await mkdir(join(f.root, "中文 路径"));
  await writeFile(join(f.root, "中文 路径", "[literal].txt"), "new\n");
  const after = await capture();
  assert.deepEqual(
    changedGitPathsSinceSnapshot(before.batch, after.batch),
    changedGitPathsSinceSnapshot(before.legacy, after.legacy),
  );
  assert.ok(
    !changedGitPathsSinceSnapshot(before.batch, after.batch).includes(join(f.root, "keep.txt")),
  );
});

test("truncated commands and index races are explicitly unavailable", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.root, "file"), "base\n");
  await f.git("add", ".");
  await f.git("commit", "-qm", "base");
  await writeFile(join(f.root, "file"), "dirty\n");
  for (const mode of ["truncated", "race"]) {
    let indexReads = 0;
    const delegate = createGitCommandProvider();
    const command: GitCommandProvider = {
      ...delegate,
      run: async (options) => {
        const result = await delegate.run(options);
        if (options.args.includes("ls-files")) {
          if (mode === "truncated") return { ...result, outputTruncated: true };
          if (++indexReads > 1)
            return { ...result, stdout: result.stdout.replace(/[a-f0-9]{40}/, "0".repeat(40)) };
        }
        return result;
      },
    };
    const service = createGitService({ commandProvider: command });
    assert.equal(
      (await service.getWorkingTreeFingerprint!({ workspacePath: f.root })).status,
      "unavailable",
    );
  }
});

function changedGitPathsSinceSnapshot(
  before: Map<string, { path: string; fingerprint: string }>,
  after: Map<string, { path: string; fingerprint: string }>,
) {
  return [
    ...new Set(
      [...after].flatMap(([key, value]) =>
        before.get(key)?.fingerprint === value.fingerprint ? [] : [value.path],
      ),
    ),
  ].sort();
}

test("conflicted index stages remain visible and content changes are detected", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.root, "conflict"), "base\n");
  await f.git("add", ".");
  await f.git("commit", "-qm", "base");
  await f.git("checkout", "-qb", "other");
  await writeFile(join(f.root, "conflict"), "other\n");
  await f.git("commit", "-qam", "other");
  await f.git("checkout", "-");
  await writeFile(join(f.root, "conflict"), "main\n");
  await f.git("commit", "-qam", "main");
  await assert.rejects(f.git("merge", "other"));
  const before = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  await writeFile(join(f.root, "conflict"), "resolved\n");
  const after = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(before.status, "available");
  assert.equal(after.status, "available");
  if (before.status === "available" && after.status === "available") {
    assert.equal(before.entries[0]?.section, "conflicted");
    assert.notEqual(before.entries[0]?.fingerprint, after.entries[0]?.fingerprint);
  }
});

test("unborn HEAD and clean filters do not require per-file blob reads", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.root, ".gitattributes"), "filtered filter=fixture\n");
  await f.git("config", "filter.fixture.clean", "cat");
  await f.git("config", "filter.fixture.smudge", "cat");
  await writeFile(join(f.root, "filtered"), "first\r\n");
  await f.git("add", ".");
  const first = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(first.status, "available");
  await writeFile(join(f.root, "filtered"), "equal\r\n");
  const second = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(second.status, "available");
  if (second.status === "available")
    assert.ok(second.entries.some((entry) => entry.section === "unstaged"));
});

test("symlink fingerprints never follow the external target", async (t) => {
  const f = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "git-fingerprint-link-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "target"), "outside\n");
  await writeFile(join(f.root, "base"), "base\n");
  await f.git("add", ".");
  await f.git("commit", "-qm", "base");
  try {
    await symlink(join(outside, "target"), join(f.root, "link"), "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("OS does not grant symlink creation");
      return;
    }
    throw error;
  }
  await f.git("add", "link");
  await f.git("commit", "-qm", "link");
  await writeFile(join(outside, "target2"), "other\n");
  await rm(join(f.root, "link"));
  await symlink(join(outside, "target2"), join(f.root, "link"), "file");
  const before = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  await writeFile(join(outside, "target2"), "changed outside\n");
  const after = await f.service.getWorkingTreeFingerprint!({ workspacePath: f.root });
  assert.equal(before.status, "available");
  assert.deepEqual(before, after);
});
