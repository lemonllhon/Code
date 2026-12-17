import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { GIT_TURN_SCRATCH_PREFIX } from "./git-turn-shadow-cleanup.js";
import type { ExecGitFn, LocatedGitWorkspace } from "./git-turn-shadow-scoped-diff.js";
import { GIT_MAX_INDEX_SNAPSHOT_BYTES } from "./git-turn-shadow-status.js";

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isInsideOrEqualRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export async function readBoundedGitIndexSnapshot(
  gitDir: string,
): Promise<{ bytes: Buffer | null; oversizedBytes?: number; sha256: string }> {
  const indexPath = join(gitDir, "index");
  let indexStats;
  try {
    indexStats = await stat(indexPath);
  } catch (error: unknown) {
    if (isEnoent(error)) {
      return { bytes: null, sha256: "empty" };
    }
    throw error;
  }
  if (indexStats.size > GIT_MAX_INDEX_SNAPSHOT_BYTES) {
    return { bytes: null, oversizedBytes: indexStats.size, sha256: "oversized" };
  }
  const bytes = await readFile(indexPath);
  if (bytes.byteLength > GIT_MAX_INDEX_SNAPSHOT_BYTES) {
    return { bytes: null, oversizedBytes: bytes.byteLength, sha256: "oversized" };
  }
  return {
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function locateGitShadowWorkspace(input: {
  execGit: ExecGitFn;
  signal?: AbortSignal;
  workingDirectory: string;
}): Promise<LocatedGitWorkspace | null> {
  const probe = await input.execGit(
    ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-path", "objects"],
    { cwd: input.workingDirectory, signal: input.signal },
  );
  if (
    probe.aborted ||
    probe.timedOut ||
    probe.truncated ||
    probe.spawnError ||
    probe.exitCode !== 0
  ) {
    return null;
  }
  const lines = probe.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 3) return null;
  const rawRoot = resolve(input.workingDirectory, lines[0]!);
  const root = await realpath(rawRoot).catch(() => rawRoot);
  const gitDir = resolve(input.workingDirectory, lines[1]!);
  const repoObjects = resolve(input.workingDirectory, lines[2]!);
  const rawTmp = tmpdir();
  const canonicalTmp = await realpath(rawTmp).catch(() => rawTmp);
  const excludedPrefixes: string[] = [];
  if (isInsideOrEqualRoot(root, canonicalTmp)) {
    const relTmp = relative(root, canonicalTmp).replace(/\\/gu, "/");
    excludedPrefixes.push(
      relTmp ? `${relTmp}/${GIT_TURN_SCRATCH_PREFIX}` : GIT_TURN_SCRATCH_PREFIX,
    );
  }
  return { excludedPrefixes, gitDir, repoObjects, root };
}
