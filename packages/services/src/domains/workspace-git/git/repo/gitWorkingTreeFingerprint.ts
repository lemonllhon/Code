import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import {
  gitWorkingTreeFingerprintResultSchema,
  type GitFileChange,
  type GitWorkingTreeFingerprintResult,
} from "@lcode/shared";
import type { GitCommandProvider } from "../providers/gitCommandProvider.js";
import type { GitCliRepo, GitStatusSnapshot } from "./gitCliTypes.js";
import { batchGitPathspecs } from "./gitPathspecBatches.js";

const CONCURRENCY = 4;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const TIMEOUT_MS = 20_000;
type FailureReason = Extract<GitWorkingTreeFingerprintResult, { status: "unavailable" }>["reason"];
class SamplingFailure extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function mapBounded<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  // 等待所有已启动读取结算，失败后不留下继续遍历整仓库的后台任务。
  let failed = false;
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (!failed && cursor < items.length) {
        const index = cursor++;
        try {
          results[index] = await read(items[index]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
  return results;
}

/** 无业务状态的只读采样 adapter。完整内容始终留在目标 Host，不进 RPC。 */
export async function readWorkingTreeFingerprint(
  repo: GitCliRepo,
  command: GitCommandProvider,
  workspacePath: string,
  selectFiles: (status: GitStatusSnapshot) => GitFileChange[],
): Promise<GitWorkingTreeFingerprintResult> {
  try {
    // baseline/final 必须独立读取；不能让 repo 的已完成缓存把两个时点合并。
    repo.invalidate(workspacePath);
    const resolution = await repo.resolveRepository(workspacePath);
    if (!resolution.isGitAvailable || !resolution.isRepository)
      return { version: 1, status: "unavailable", reason: "not-repository" };
    const repoRoot = await realpath(resolution.repoRoot);
    const run = async (args: string[]) => {
      const result = await command.run({
        cwd: resolution.repoRoot,
        args,
        timeoutMs: TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        env: { GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" },
      });
      if (result.outputTruncated) throw new SamplingFailure("budget");
      if (result.exitCode !== 0 || result.timedOut) throw new SamplingFailure("read-failed");
      return result.stdout;
    };
    const statusArgs = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];
    const statusBefore = await run(statusArgs);
    const status = await repo.getStatus(workspacePath);
    const files = selectFiles(status);
    if (files.length > MAX_ENTRIES) throw new SamplingFailure("budget");
    const originals = new Map(status.entries.map((entry) => [entry.path, entry.originalPath]));
    const paths = [
      ...new Set(
        files.flatMap((file) =>
          [file.repoRelativePath, originals.get(file.repoRelativePath)].filter(
            (path): path is string => Boolean(path),
          ),
        ),
      ),
    ];
    const readIndex = async () => {
      const index = new Map<string, string[]>(),
        staged = new Map<string, string>();
      for (const batch of batchGitPathspecs(paths)) {
        const [indexText, stagedText] = await Promise.all([
          run(["ls-files", "--stage", "-z", "--", ...batch]),
          run([
            "diff",
            "--cached",
            "--raw",
            "-z",
            "--no-abbrev",
            "--no-renames",
            "--no-ext-diff",
            "--",
            ...batch,
          ]),
        ]);
        for (const line of indexText.split("\0").filter(Boolean)) {
          const tab = line.indexOf("\t");
          if (tab < 0) throw new SamplingFailure("read-failed");
          const path = line.slice(tab + 1);
          index.set(path, [...(index.get(path) ?? []), line.slice(0, tab)]);
        }
        const records = stagedText.split("\0").filter(Boolean);
        for (let i = 0; i < records.length; i += 2) {
          if (!records[i]?.startsWith(":") || !records[i + 1])
            throw new SamplingFailure("read-failed");
          staged.set(records[i + 1]!, records[i]!);
        }
      }
      const key = JSON.stringify([[...index], [...staged]]);
      return { index, staged, key };
    };
    const before = await readIndex();
    let totalBytes = 0;
    const hashFile = async (file: GitFileChange) => {
      const path = resolve(resolution.repoRoot, file.repoRelativePath);
      const relativePath = relative(resolution.repoRoot, path);
      if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`))
        throw new SamplingFailure("read-failed");
      const parent = relative(repoRoot, await realpath(dirname(path)));
      if (parent === ".." || parent.startsWith(`..${sep}`))
        throw new SamplingFailure("read-failed");
      let stat;
      try {
        stat = await lstat(path, { bigint: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && file.kind === "deleted")
          return "deleted";
        throw error;
      }
      if (stat.isDirectory()) {
        // submodule/目录降级保留原 Git diff 语义，不自行递归扫描或跟随仓库外链接。
        const diff = await repo.getDiff({ workspacePath, path: file.path, sourceId: "unstaged" });
        if (diff.availability === "unavailable" || diff.availability === "truncated")
          throw new SamplingFailure("read-failed");
        return digest(JSON.stringify([diff.availability, diff.patch, diff.afterContent]));
      }
      const hash = createHash("sha256");
      const statKey = (value: typeof stat) =>
        [value.ino, value.mode, value.size, value.mtimeNs, value.ctimeNs].map(String).join(":");
      // 链接本身是 Git 内容，不读取链接指向的外部文件。
      if (stat.isSymbolicLink()) hash.update(await readlink(path));
      else if (stat.isFile()) {
        if (stat.size > BigInt(MAX_FILE_BYTES)) throw new SamplingFailure("budget");
        let bytes = 0;
        for await (const chunk of createReadStream(path, { highWaterMark: 64 * 1024 })) {
          bytes += chunk.length;
          totalBytes += chunk.length;
          if (bytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES)
            throw new SamplingFailure("budget");
          hash.update(chunk);
        }
      } else throw new SamplingFailure("read-failed");
      if (statKey(stat) !== statKey(await lstat(path, { bigint: true })))
        throw new SamplingFailure("changed");
      return `${stat.isSymbolicLink() ? "link" : "file"}:${process.platform === "win32" ? "" : String(stat.mode & 0o111n)}:${hash.digest("hex")}`;
    };
    const entries = await mapBounded(files, async (file) => {
      const original = originals.get(file.repoRelativePath);
      const fingerprint = digest(
        JSON.stringify([
          file.kind,
          file.added,
          file.removed,
          file.isUntracked,
          file.isConflicted,
          before.index.get(file.repoRelativePath),
          original ? before.index.get(original) : undefined,
          file.isStaged
            ? [
                before.staged.get(file.repoRelativePath),
                original ? before.staged.get(original) : undefined,
              ]
            : await hashFile(file),
        ]),
      );
      return {
        path: file.path,
        repoRelativePath: file.repoRelativePath,
        section: file.section,
        fingerprint,
      };
    });
    const after = await readIndex();
    if (before.key !== after.key || statusBefore !== (await run(statusArgs)))
      throw new SamplingFailure("changed");
    if (Buffer.byteLength(JSON.stringify(entries), "utf8") > MAX_OUTPUT_BYTES)
      throw new SamplingFailure("budget");
    return gitWorkingTreeFingerprintResultSchema.parse({
      version: 1,
      status: "available",
      entries,
    });
  } catch (error) {
    // 未读全/并发变更不是 clean，也不触发第二次逐文件全量采样。
    return {
      version: 1,
      status: "unavailable",
      reason: error instanceof SamplingFailure ? error.reason : "read-failed",
    };
  }
}
