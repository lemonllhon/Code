import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Logger } from "../deps.js";
import { tripRepoGitShadowCircuit } from "./git-turn-shadow-coordinator.js";
import type { GitShadowExecResult, RunGitShadowCommandOptions } from "./git-turn-shadow-process.js";
import {
  classifyChangedWorktreePaths,
  type WorktreeEntryFingerprint,
} from "./git-turn-shadow-status.js";

export const GIT_MAX_TURN_DIFF_FILES = 200;
const GIT_ADD_PATHSPEC_BATCH_SIZE = 64;

export interface GitTurnDiffEntry {
  additions: number;
  binary: boolean;
  deletions: number;
  oldRelativePath?: string;
  path: string;
  relativePath: string;
}

export interface LocatedGitWorkspace {
  excludedPrefixes: readonly string[];
  gitDir: string;
  repoObjects: string;
  root: string;
}

export type ExecGitFn = (
  args: readonly string[],
  runOptions: Omit<RunGitShadowCommandOptions, "gitArgsPrefix" | "gitExecutable" | "timeoutMs">,
) => Promise<GitShadowExecResult>;

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isValidGitOid(oid: string): boolean {
  return /^[0-9a-f]{40,64}$/iu.test(oid);
}

export function parseGitDiffTreeNumstatZ(
  output: string,
  repoRoot: string,
): GitTurnDiffEntry[] {
  if (!output) return [];
  const queue = output.split("\0");
  if (queue.at(-1) !== "") {
    throw new Error("git diff-tree numstat output is not NUL-terminated");
  }
  queue.pop();
  const entries: GitTurnDiffEntry[] = [];
  while (queue.length > 0 && entries.length < GIT_MAX_TURN_DIFF_FILES) {
    const record = queue.shift()!;
    const firstTab = record.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
    if (secondTab < 0) {
      throw new Error(`Malformed git numstat record: ${record}`);
    }
    const addedRaw = record.slice(0, firstTab);
    const deletedRaw = record.slice(firstTab + 1, secondTab);
    const rawPath = record.slice(secondTab + 1);
    let relativePath = rawPath;
    let oldRelativePath: string | undefined;
    if (relativePath === "") {
      oldRelativePath = queue.shift();
      const renamed = queue.shift();
      if (oldRelativePath === undefined || renamed === undefined) {
        throw new Error("Malformed git numstat rename record");
      }
      relativePath = renamed;
    }
    const binary = addedRaw === "-";
    entries.push({
      additions: binary ? 0 : Math.max(0, Number.parseInt(addedRaw, 10) || 0),
      binary,
      deletions: binary ? 0 : Math.max(0, Number.parseInt(deletedRaw, 10) || 0),
      ...(oldRelativePath ? { oldRelativePath } : {}),
      path: resolve(repoRoot, relativePath),
      relativePath,
    });
  }
  return entries;
}

async function writeTreeForIndex(input: {
  circuitCooldownMs?: number;
  execGit: ExecGitFn;
  indexPath: string;
  logger?: Logger;
  shadowEnv: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  timeoutMs: number;
  workspace: LocatedGitWorkspace;
}): Promise<string | null> {
  const tree = await input.execGit(["write-tree"], {
    cwd: input.workspace.root,
    env: { ...input.shadowEnv, GIT_INDEX_FILE: input.indexPath },
    signal: input.signal,
  });
  if (tree.timedOut) {
    tripRepoGitShadowCircuit({
      cooldownMs: input.circuitCooldownMs,
      detail: { stage: "write_tree", timeoutMs: input.timeoutMs },
      logger: input.logger,
      reason: "timeout",
      repoRoot: input.workspace.root,
    });
    return null;
  }
  if (tree.aborted || tree.truncated || tree.exitCode !== 0) return null;
  const oid = tree.stdout.trim();
  return isValidGitOid(oid) ? oid : null;
}

async function collectIndexChangedPaths(input: {
  afterBytes: Buffer | null;
  beforeBytes: Buffer | null;
  circuitCooldownMs?: number;
  execGit: ExecGitFn;
  logger?: Logger;
  scratch: string;
  shadowEnv: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  timeoutMs: number;
  workspace: LocatedGitWorkspace;
}): Promise<Set<string>> {
  const rawBeforeIndex = join(input.scratch, "raw-before.index");
  const rawAfterIndex = join(input.scratch, "raw-after.index");
  if (input.beforeBytes) await writeFile(rawBeforeIndex, input.beforeBytes);
  if (input.afterBytes) await writeFile(rawAfterIndex, input.afterBytes);
  const t0 = await writeTreeForIndex({ ...input, indexPath: rawBeforeIndex });
  const t1 = await writeTreeForIndex({ ...input, indexPath: rawAfterIndex });
  if (!t0 || !t1 || t0 === t1) return new Set();
  const diff = await input.execGit(["diff-tree", "-r", "--name-only", "-z", t0, t1], {
    cwd: input.workspace.root,
    env: input.shadowEnv,
    signal: input.signal,
  });
  if (diff.aborted || diff.timedOut || diff.truncated || diff.exitCode !== 0 || !diff.stdout) {
    return new Set();
  }
  return new Set(diff.stdout.split("\0").filter((item) => item.length > 0));
}

async function applyPreExistingOverridesToBeforeIndex(input: {
  beforeEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  beforeIndexPath: string;
  execGit: ExecGitFn;
  shadowEnv: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  smallPaths: readonly string[];
  workspace: LocatedGitWorkspace;
}): Promise<boolean> {
  const removals: string[] = [];
  const indexInfoRecords: string[] = [];
  const indexEnv = { ...input.shadowEnv, GIT_INDEX_FILE: input.beforeIndexPath };

  for (const relPath of input.smallPaths) {
    const before = input.beforeEntries.get(relPath);
    if (!before) continue;
    if (!before.exists) {
      removals.push(relPath);
      continue;
    }
    if (before.isSymbolicLink && before.symlinkTarget !== undefined) {
      const hashed = await input.execGit(["hash-object", "-w", "--stdin"], {
        cwd: input.workspace.root,
        env: input.shadowEnv,
        signal: input.signal,
        stdin: Buffer.from(before.symlinkTarget, "utf8"),
      });
      const oid = hashed.stdout.trim();
      if (hashed.exitCode !== 0 || !isValidGitOid(oid)) return false;
      indexInfoRecords.push(`120000 ${oid}\t${relPath}\0`);
      continue;
    }
    if (before.preContent !== undefined) {
      const hashed = await input.execGit(["hash-object", "-w", "--stdin", `--path=${relPath}`], {
        cwd: input.workspace.root,
        env: input.shadowEnv,
        signal: input.signal,
        stdin: before.preContent,
      });
      const oid = hashed.stdout.trim();
      if (hashed.exitCode !== 0 || !isValidGitOid(oid)) return false;
      const mode =
        process.platform !== "win32" && (Number(before.mode) & 0o111) !== 0 ? "100755" : "100644";
      indexInfoRecords.push(`${mode} ${oid}\t${relPath}\0`);
    }
  }

  if (removals.length > 0) {
    const removed = await input.execGit(["update-index", "--force-remove", "-z", "--stdin"], {
      cwd: input.workspace.root,
      env: indexEnv,
      signal: input.signal,
      stdin: `${removals.join("\0")}\0`,
    });
    if (removed.exitCode !== 0) return false;
  }
  if (indexInfoRecords.length > 0) {
    const updated = await input.execGit(["update-index", "-z", "--index-info"], {
      cwd: input.workspace.root,
      env: indexEnv,
      signal: input.signal,
      stdin: indexInfoRecords.join(""),
    });
    if (updated.exitCode !== 0) return false;
  }
  return true;
}

export async function runScopedGitShadowDiff(input: {
  afterEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  afterIndexBytes: Buffer | null;
  beforeEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  beforeIndexBytes: Buffer | null;
  circuitCooldownMs?: number;
  execGit: ExecGitFn;
  indexChanged: boolean;
  logger?: Logger;
  scratch: string;
  signal?: AbortSignal;
  timeoutMs: number;
  workspace: LocatedGitWorkspace;
}): Promise<GitTurnDiffEntry[]> {
  const privateObjects = join(input.scratch, "objects");
  await mkdir(privateObjects, { recursive: true });
  const shadowEnv: Readonly<Record<string, string>> = {
    GIT_ALTERNATE_OBJECT_DIRECTORIES: input.workspace.repoObjects,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_OBJECT_DIRECTORY: privateObjects,
  };

  const extraChangedPaths = input.indexChanged
    ? await collectIndexChangedPaths({
        afterBytes: input.afterIndexBytes,
        beforeBytes: input.beforeIndexBytes,
        circuitCooldownMs: input.circuitCooldownMs,
        execGit: input.execGit,
        logger: input.logger,
        scratch: input.scratch,
        shadowEnv,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        workspace: input.workspace,
      })
    : undefined;

  const classified = await classifyChangedWorktreePaths({
    afterEntries: input.afterEntries,
    beforeEntries: input.beforeEntries,
    extraChangedPaths,
    repoRoot: input.workspace.root,
  });
  if (classified.smallTextChangedPaths.length === 0) {
    return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
  }

  const beforeIndexPath = join(input.scratch, "before.index");
  if (input.beforeIndexBytes) {
    await writeFile(beforeIndexPath, input.beforeIndexBytes);
  }
  const overridesOk = await applyPreExistingOverridesToBeforeIndex({
    beforeEntries: input.beforeEntries,
    beforeIndexPath,
    execGit: input.execGit,
    shadowEnv,
    signal: input.signal,
    smallPaths: classified.smallTextChangedPaths,
    workspace: input.workspace,
  });
  if (!overridesOk) return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);

  const beforeTree = await writeTreeForIndex({
    circuitCooldownMs: input.circuitCooldownMs,
    execGit: input.execGit,
    indexPath: beforeIndexPath,
    logger: input.logger,
    shadowEnv,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    workspace: input.workspace,
  });
  if (!beforeTree) return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);

  const afterIndexPath = join(input.scratch, "after.index");
  await copyFile(beforeIndexPath, afterIndexPath).catch((copyErr: unknown) => {
    if (!isEnoent(copyErr)) throw copyErr;
  });

  for (
    let offset = 0;
    offset < classified.smallTextChangedPaths.length;
    offset += GIT_ADD_PATHSPEC_BATCH_SIZE
  ) {
    const batch = classified.smallTextChangedPaths.slice(
      offset,
      offset + GIT_ADD_PATHSPEC_BATCH_SIZE,
    );
    const added = await input.execGit(["add", "--all", "--ignore-errors", "--", ...batch], {
      cwd: input.workspace.root,
      env: { ...shadowEnv, GIT_INDEX_FILE: afterIndexPath },
      signal: input.signal,
    });
    if (added.timedOut) {
      tripRepoGitShadowCircuit({
        cooldownMs: input.circuitCooldownMs,
        detail: { stage: "scoped_add", timeoutMs: input.timeoutMs },
        logger: input.logger,
        reason: "timeout",
        repoRoot: input.workspace.root,
      });
      return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
    }
    if (added.aborted || (added.exitCode !== 0 && added.exitCode !== 1)) {
      return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
    }
  }

  const afterTree = await writeTreeForIndex({
    circuitCooldownMs: input.circuitCooldownMs,
    execGit: input.execGit,
    indexPath: afterIndexPath,
    logger: input.logger,
    shadowEnv,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    workspace: input.workspace,
  });
  if (!afterTree || afterTree === beforeTree) {
    return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
  }

  const diff = await input.execGit(
    ["diff-tree", "-r", "-M", "-z", "--numstat", beforeTree, afterTree],
    { cwd: input.workspace.root, env: shadowEnv, signal: input.signal },
  );
  if (diff.timedOut) {
    tripRepoGitShadowCircuit({
      cooldownMs: input.circuitCooldownMs,
      detail: { stage: "diff_tree", timeoutMs: input.timeoutMs },
      logger: input.logger,
      reason: "timeout",
      repoRoot: input.workspace.root,
    });
    return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
  }
  if (diff.aborted || diff.truncated || diff.exitCode !== 0) {
    return classified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
  }

  const mergedByRel = new Map<string, GitTurnDiffEntry>();
  for (const entry of classified.directEntries) {
    mergedByRel.set(entry.relativePath, entry);
  }
  for (const entry of parseGitDiffTreeNumstatZ(diff.stdout, input.workspace.root)) {
    mergedByRel.set(entry.relativePath, entry);
  }
  return Array.from(mergedByRel.values())
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
    .slice(0, GIT_MAX_TURN_DIFF_FILES);
}
