import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Logger } from "../deps.js";
import {
  removeGitTurnScratchDir,
  sweepStaleGitTurnScratchDirs,
} from "./git-turn-shadow-cleanup.js";
import {
  getRepoGitShadowCircuitState,
  resetGitTurnShadowCoordinatorForTesting,
} from "./git-turn-shadow-coordinator.js";
import { createGitTurnShadowSession } from "./git-turn-shadow-diff.js";
import { runGitShadowCommand } from "./git-turn-shadow-process.js";
import { isBinaryOrMediaShadowPath } from "./git-turn-shadow-status.js";

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
    },
  }).trim();
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

test("isBinaryOrMediaShadowPath classifies media/archive/model binaries without misclassifying TypeScript or text", () => {
  for (const textPath of [
    "src/index.ts",
    "src/module.mts",
    "src/common.cts",
    "src/App.tsx",
    "src/View.vue",
    "scripts/run.py",
    "docs/guide.md",
    "assets/icon.svg",
    "config/settings.json",
  ]) {
    assert.equal(isBinaryOrMediaShadowPath(textPath), false, `expected text path: ${textPath}`);
  }
  for (const binPath of [
    "renders/final_cut.mp4",
    "renders/clip.MOV",
    "renders/raw.mkv",
    "models/weights.safetensors",
    "models/net.onnx",
    "bundles/release.zip",
    "data/cache.sqlite3",
  ]) {
    assert.equal(isBinaryOrMediaShadowPath(binPath), true, `expected binary path: ${binPath}`);
  }
});

test("GitTurnShadowSession never reads or hashes untouched or newly rendered large .mp4 files and creates zero scratch dir on no-op", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-git-media-repo-"));
  const helperDir = await mkdtemp(join(tmpdir(), "lcode-git-spy-"));
  const emptyGlobalConfig = join(root, ".empty-gitconfig");
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = emptyGlobalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  t.after(async () => {
    resetGitTurnShadowCoordinatorForTesting();
    if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
    await rm(root, { force: true, recursive: true });
    await rm(helperDir, { force: true, recursive: true });
  });

  await writeFile(emptyGlobalConfig, "[core]\n\tautocrlf = false\n", "utf8");
  runGit(root, ["init"]);
  await writeFile(join(root, ".gitignore"), ".empty-gitconfig\n", "utf8");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "cut.ts"), "export const fps = 30;\n", "utf8");
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-m", "init"]);

  // Pre-populate large untracked .mp4 files (> 2 MiB) that are NOT in .gitignore
  await mkdir(join(root, "renders"), { recursive: true });
  const bigVideoBuffer = Buffer.alloc(2.5 * 1024 * 1024, 0xab);
  await writeFile(join(root, "renders", "existing-a.mp4"), bigVideoBuffer);
  await writeFile(join(root, "renders", "existing-b.mp4"), bigVideoBuffer);

  const logFile = join(helperDir, "git-calls.jsonl");
  const spyScript = join(helperDir, "git-spy.mjs");
  await writeFile(
    spyScript,
    `
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + "\\n");
const res = spawnSync("git", args, { stdio: "inherit", env: process.env });
process.exit(res.status ?? 1);
`,
    "utf8",
  );

  const session = createGitTurnShadowSession({
    gitArgsPrefix: [spyScript],
    gitExecutable: process.execPath,
    skipBackgroundStaleSweep: true,
    workingDirectory: root,
  });

  // 1) No-op Bash (e.g., Python/ffprobe inspection): zero scratch dir created, zero git add calls
  const snap1 = await session.snapshotBeforeBash();
  assert.ok(snap1);
  assert.equal(session.getScratchDirectoryForTesting(), null);
  const noopDiffs = await session.collectDiffAfterBash(snap1);
  assert.deepEqual(noopDiffs, []);
  assert.equal(session.getScratchDirectoryForTesting(), null);

  // 2) Bash edits src/cut.ts AND produces a new 2.5 MiB renders/new-render.mp4
  const snap2 = await session.snapshotBeforeBash();
  await writeFile(
    join(root, "src", "cut.ts"),
    "export const fps = 60;\nexport const hdr = true;\n",
    "utf8",
  );
  await writeFile(join(root, "renders", "new-render.mp4"), bigVideoBuffer);
  const diffs = await session.collectDiffAfterBash(snap2);
  await session.cleanup();

  const byRel = new Map(diffs.map((d) => [d.relativePath, d]));
  assert.equal(diffs.length, 2);
  assert.deepEqual(
    {
      additions: byRel.get("src/cut.ts")?.additions,
      binary: byRel.get("src/cut.ts")?.binary,
      deletions: byRel.get("src/cut.ts")?.deletions,
    },
    { additions: 2, binary: false, deletions: 1 },
  );
  assert.deepEqual(
    {
      additions: byRel.get("renders/new-render.mp4")?.additions,
      binary: byRel.get("renders/new-render.mp4")?.binary,
      deletions: byRel.get("renders/new-render.mp4")?.deletions,
    },
    { additions: 0, binary: true, deletions: 0 },
  );

  // Verify zero unbounded `git add --all` and zero `.mp4` paths ever passed to `git add` or `hash-object`
  const recordedCalls = (await readFile(logFile, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  for (const argv of recordedCalls) {
    if (argv[0] === "add") {
      assert.equal(
        argv.includes("--"),
        true,
        `git add must always be pathspec-scoped: ${argv.join(" ")}`,
      );
    }
    assert.equal(
      argv.some((arg) => arg.endsWith(".mp4")),
      false,
      `.mp4 binary must never be passed to git subprocesses: ${argv.join(" ")}`,
    );
  }
});

test("GitTurnShadowSession accurately computes incremental deltas on already-dirty files and in-Bash git commits", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "lcode-git-dirty-step-"));
  const emptyGlobalConfig = join(repo, ".empty-gitconfig");
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = emptyGlobalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  t.after(async () => {
    resetGitTurnShadowCoordinatorForTesting();
    if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
    await rm(repo, { force: true, recursive: true });
  });

  await writeFile(emptyGlobalConfig, "[core]\n\tautocrlf = false\n", "utf8");
  runGit(repo, ["init"]);
  await writeFile(join(repo, ".gitignore"), ".empty-gitconfig\n", "utf8");
  await writeFile(join(repo, "a.ts"), "const x = 1;\n", "utf8");
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-m", "init"]);

  // Pre-existing unstaged dirty lines before Bash runs
  await writeFile(join(repo, "a.ts"), "const x = 1;\nconst preDirty = 2;\n", "utf8");
  await writeFile(join(repo, "draft.md"), "line 1\nline 2\n", "utf8");

  const session = createGitTurnShadowSession({
    skipBackgroundStaleSweep: true,
    workingDirectory: repo,
  });

  // Step 1: Bash adds only 1 line to already-dirty a.ts and 1 line to already-untracked draft.md
  const snap1 = await session.snapshotBeforeBash();
  await writeFile(
    join(repo, "a.ts"),
    "const x = 1;\nconst preDirty = 2;\nconst addedByBash = 3;\n",
    "utf8",
  );
  await writeFile(join(repo, "draft.md"), "line 1\nline 2\nline 3\n", "utf8");
  const diffs1 = await session.collectDiffAfterBash(snap1);
  const byRel1 = new Map(diffs1.map((d) => [d.relativePath, d]));
  assert.deepEqual(
    { additions: byRel1.get("a.ts")?.additions, deletions: byRel1.get("a.ts")?.deletions },
    { additions: 1, deletions: 0 },
  );
  assert.deepEqual(
    { additions: byRel1.get("draft.md")?.additions, deletions: byRel1.get("draft.md")?.deletions },
    { additions: 1, deletions: 0 },
  );

  // Step 2: Bash generates committed.ts and commits it directly inside Bash
  const snap2 = await session.snapshotBeforeBash();
  await writeFile(join(repo, "committed.ts"), "export const ok = true;\n", "utf8");
  runGit(repo, ["add", "committed.ts"]);
  runGit(repo, ["commit", "-m", "committed inside bash"]);
  const diffs2 = await session.collectDiffAfterBash(snap2);
  await session.cleanup();
  assert.equal(diffs2.length, 1);
  assert.equal(diffs2[0]?.relativePath, "committed.ts");
  assert.equal(diffs2[0]?.additions, 1);
});

test("runGitShadowCommand terminates both outer shim and nested worker child on timeout and releases scratch file locks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-git-treekill-"));
  const scratch = await mkdtemp(join(tmpdir(), "lcode-git-turn-locktest-"));
  t.after(async () => {
    await rm(dir, { force: true, recursive: true });
    await rm(scratch, { force: true, recursive: true });
  });

  const readyFile = join(dir, "worker-ready.json");
  const lockedBlobPath = join(scratch, "tmp_obj_active");
  const workerScript = join(dir, "worker.mjs");
  const shimScript = join(dir, "shim.mjs");
  await writeFile(
    workerScript,
    `
import { openSync, writeFileSync } from "node:fs";
const fd = openSync(${JSON.stringify(lockedBlobPath)}, "w");
writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ workerPid: process.pid }));
setInterval(() => {}, 1_000);
void fd;
`,
    "utf8",
  );
  await writeFile(
    shimScript,
    `
import { spawn } from "node:child_process";
const worker = spawn(process.execPath, [${JSON.stringify(workerScript)}], {
  stdio: "inherit",
  windowsHide: true,
});
worker.on("exit", (code) => process.exit(code ?? 0));
`,
    "utf8",
  );

  const commandPromise = runGitShadowCommand(["add", "--all"], {
    cwd: dir,
    gitArgsPrefix: [shimScript],
    gitExecutable: process.execPath,
    timeoutMs: 350,
  });

  // Synchronize deterministically on worker readiness handshake file before timeout fires
  let workerPid = 0;
  while (workerPid === 0) {
    try {
      const parsed = JSON.parse(await readFile(readyFile, "utf8")) as { workerPid: number };
      workerPid = parsed.workerPid;
    } catch (waitReadyIgnored) {
      // 子进程尚未落盘握手文件时短暂让出事件循环重试。
      void waitReadyIgnored;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  assert.ok(workerPid > 0);

  const res = await commandPromise;
  assert.equal(res.timedOut, true);
  assert.equal(isPidAlive(workerPid), false, "nested worker process must not survive as an orphan");

  const removed = await removeGitTurnScratchDir(scratch);
  assert.equal(removed, true);
  await assert.rejects(() => stat(scratch), /ENOENT/);
});

test("Repo circuit breaker opens on timeout or excessive dirty entries and prevents 14-process avalanche", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "lcode-git-circuit-"));
  const oversizedRepo = await mkdtemp(join(tmpdir(), "lcode-git-oversized-"));
  const helperDir = await mkdtemp(join(tmpdir(), "lcode-git-slow-"));
  const emptyGlobalConfig = join(helperDir, ".empty-gitconfig");
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = emptyGlobalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  t.after(async () => {
    resetGitTurnShadowCoordinatorForTesting();
    if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
    await rm(repo, { force: true, recursive: true });
    await rm(oversizedRepo, { force: true, recursive: true });
    await rm(helperDir, { force: true, recursive: true });
  });

  await writeFile(emptyGlobalConfig, "[core]\n\tautocrlf = false\n", "utf8");

  runGit(repo, ["init"]);
  const countFile = join(helperDir, "status-count.txt");
  const slowScript = join(helperDir, "slow-git.mjs");
  await writeFile(
    slowScript,
    `
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "status") {
  appendFileSync(${JSON.stringify(countFile)}, "1\\n");
  setTimeout(() => process.exit(0), 10_000);
} else {
  const res = spawnSync("git", args, { stdio: "inherit", env: process.env });
  process.exit(res.status ?? 1);
}
`,
    "utf8",
  );

  const warnings: Array<{ context?: Record<string, unknown>; message: string }> = [];
  const mockLogger: Logger = {
    child: () => mockLogger,
    debug: () => {},
    error: () => {},
    info: () => {},
    warn: (message, context) => {
      warnings.push({ context, message });
    },
  };

  const sessionA = createGitTurnShadowSession({
    circuitCooldownMs: 60_000,
    commandTimeoutMs: 180,
    gitArgsPrefix: [slowScript],
    gitExecutable: process.execPath,
    logger: mockLogger,
    skipBackgroundStaleSweep: true,
    workingDirectory: repo,
  });
  const sessionB = createGitTurnShadowSession({
    circuitCooldownMs: 60_000,
    commandTimeoutMs: 180,
    gitArgsPrefix: [slowScript],
    gitExecutable: process.execPath,
    logger: mockLogger,
    skipBackgroundStaleSweep: true,
    workingDirectory: repo,
  });

  // First probe times out and opens repo circuit breaker
  const first = await sessionA.snapshotBeforeBash();
  assert.equal(first, null);
  assert.equal(getRepoGitShadowCircuitState(repo).open, true);
  assert.equal(getRepoGitShadowCircuitState(repo).reason, "timeout");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.context?.event, "turn.git_shadow.circuit_open");

  // 10 subsequent / parallel probes across both sessions must spawn ZERO extra git status processes
  const followUps = await Promise.all([
    ...Array.from({ length: 5 }, () => sessionA.snapshotBeforeBash()),
    ...Array.from({ length: 5 }, () => sessionB.snapshotBeforeBash()),
  ]);
  assert.equal(followUps.every((item) => item === null), true);

  const statusInvocations = (await readFile(countFile, "utf8")).trim().split("\n").length;
  assert.equal(statusInvocations, 1);

  // Oversized dirty count circuit breaker check
  runGit(oversizedRepo, ["init"]);
  for (let i = 0; i < 6; i += 1) {
    await writeFile(join(oversizedRepo, `u-${i}.txt`), "x\n", "utf8");
  }
  const oversizedSession = createGitTurnShadowSession({
    circuitCooldownMs: 60_000,
    logger: mockLogger,
    maxDirtyStatusEntries: 4,
    skipBackgroundStaleSweep: true,
    workingDirectory: oversizedRepo,
  });
  assert.equal(await oversizedSession.snapshotBeforeBash(), null);
  assert.equal(getRepoGitShadowCircuitState(oversizedRepo).reason, "too_many_dirty_entries");
});

test("sweepStaleGitTurnScratchDirs reclaims expired lcode-git-turn-* dirs while preserving fresh and unrelated dirs", async (t) => {
  const fakeTempRoot = await mkdtemp(join(tmpdir(), "lcode-sweep-root-"));
  t.after(async () => {
    await rm(fakeTempRoot, { force: true, recursive: true });
  });

  const baseNowMs = 1_800_000_000_000;
  const staleA = join(fakeTempRoot, "lcode-git-turn-stale-a");
  const staleB = join(fakeTempRoot, "lcode-git-turn-stale-b");
  const fresh = join(fakeTempRoot, "lcode-git-turn-fresh");
  const unrelated = join(fakeTempRoot, "other-app-temp");

  for (const dir of [staleA, staleB, fresh, unrelated]) {
    await mkdir(join(dir, "objects"), { recursive: true });
    await writeFile(join(dir, "objects", "blob"), "data", "utf8");
  }

  const twoHoursAgoSec = (baseNowMs - 2 * 60 * 60 * 1_000) / 1_000;
  const fiveMinutesAgoSec = (baseNowMs - 5 * 60 * 1_000) / 1_000;
  await utimes(staleA, twoHoursAgoSec, twoHoursAgoSec);
  await utimes(staleB, twoHoursAgoSec, twoHoursAgoSec);
  await utimes(fresh, fiveMinutesAgoSec, fiveMinutesAgoSec);
  await utimes(unrelated, twoHoursAgoSec, twoHoursAgoSec);

  const reclaimed = await sweepStaleGitTurnScratchDirs({
    maxAgeMs: 60 * 60 * 1_000,
    nowMs: baseNowMs,
    tempRoot: fakeTempRoot,
  });

  assert.equal(reclaimed, 2);
  await assert.rejects(() => stat(staleA), /ENOENT/);
  await assert.rejects(() => stat(staleB), /ENOENT/);
  assert.equal((await stat(fresh)).isDirectory(), true);
  assert.equal((await stat(unrelated)).isDirectory(), true);
});
