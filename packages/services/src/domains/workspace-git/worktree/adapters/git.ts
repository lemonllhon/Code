import { access, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { isGitUnavailableError } from "@lcode/shared";
import type { WorktreeBinding } from "../contract.js";
import type { WorktreeGitPort } from "../nodeTypes.js";
import type { WorktreeGit } from "../app/ports.js";
import { canonicalMissingPath } from "./missingPath.js";

function parseWorktreePorcelainFields(
  fields: readonly string[],
): Array<{ path: string; branch?: string }> {
  const entries: Array<{ path: string; branch?: string }> = [];
  let current: { path: string; branch?: string } | null = null;
  for (const field of fields) {
    if (!field) {
      if (current) {
        entries.push(current);
        current = null;
      }
      continue;
    }
    if (field.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: resolve(field.slice(9)) };
      continue;
    }
    if (current && field.startsWith("branch refs/heads/")) {
      current.branch = field.slice("branch refs/heads/".length);
    }
  }
  if (current) entries.push(current);
  return entries;
}

export function createWorktreeGit(port: WorktreeGitPort): WorktreeGit {
  async function command(
    cwd: string,
    args: string[],
    extra?: { stdin?: string; env?: Record<string, string> },
  ) {
    const result = await port.run({
      cwd,
      args,
      ...extra,
      maxOutputBytes: 8 * 1024 * 1024,
      // 删除含数十万个依赖文件的目录属于长文件操作，不能被普通 Git 命令的 15 秒预算中断。
      ...(args[0] === "worktree" && args[1] === "remove" ? { timeoutMs: 10 * 60_000 } : {}),
    });
    // 根因：大依赖目录的忽略文件输出被截断时 stderr 为空，旧实现吞掉了真正的失败原因。
    if (result.timedOut) throw new Error(`Git worktree command timed out: ${args[0]}`);
    if (result.outputTruncated)
      throw new Error(`Git worktree command output exceeded limit: ${args[0]}`);
    if (result.exitCode !== 0)
      throw new Error(
        result.stderr.trim() || `Git worktree command failed: ${args[0]} (${result.exitCode})`,
      );
    return result.stdout.trim();
  }
  async function inspect(path: string) {
    // 根因：--path-format=absolute 需要 Git >= 2.31，远端旧版 Linux（如 Git 2.25-2.30）会直接报错，
    // 导致普通 Git 正常但 worktree.getCapabilities 静默降级为不支持。
    // 修复依据：单次 rev-parse 去掉 --path-format=absolute，按命令 cwd 对 --git-common-dir 做 resolve 后再 realpath，
    // 兼容 Git >= 2.5 且保留单进程探测性能。
    const output = await command(path, [
      "rev-parse",
      "--show-toplevel",
      "--git-common-dir",
      "HEAD^{commit}",
      "--symbolic-full-name",
      "HEAD",
    ]);
    const [rawRoot, rawCommonDir, head, rawRef = ""] = output.split(/\r?\n/);
    if (!rawRoot || !rawCommonDir || !head) {
      throw new Error("Git worktree command failed: rev-parse");
    }
    const [root, commonDirectory] = await Promise.all([
      realpath(rawRoot),
      realpath(resolve(path, rawCommonDir)),
    ]);
    const branch = rawRef.startsWith("refs/heads/") ? rawRef.slice("refs/heads/".length) : "";
    return { root, commonDirectory, head, branch };
  }
  async function assertIdle(path: string, intent?: "remove") {
    // 切换分支后即使状态干净，锁和进行中的 Git 操作也会阻止安全移除。必须在清理会话前检查。
    const privateDir =
      intent === "remove"
        ? resolve(path, await command(path, ["rev-parse", "--git-dir"]))
        : undefined;
    for (const marker of [
      ...(privateDir ? ["locked", "BISECT_START", "sequencer"] : []),
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "index.lock",
    ]) {
      // 修复依据：去掉 --path-format=absolute，对 --git-path 返回值按 cwd 做 resolve，兼容旧版远端 Git。
      const candidate = privateDir
        ? join(privateDir, marker)
        : resolve(path, await command(path, ["rev-parse", "--git-path", marker]));
      try {
        await access(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      throw new Error(`Git operation is already in progress: ${marker}`);
    }
  }
  async function listWorktrees(root: string): Promise<Array<{ path: string; branch?: string }>> {
    // 根因：git worktree list --porcelain -z 需要 Git >= 2.36，Ubuntu 22.04（Git 2.34）等远端会报 unknown switch。
    // 修复依据：优先使用 -z 保留含换行路径安全；仅在 Git 明确拒绝 -z 参数时降级到 --porcelain 逐行解析。
    const nulResult = await port.run({
      cwd: root,
      args: ["worktree", "list", "--porcelain", "-z"],
      maxOutputBytes: 8 * 1024 * 1024,
    });
    if (nulResult.timedOut) throw new Error("Git worktree command timed out: worktree");
    if (nulResult.outputTruncated)
      throw new Error("Git worktree command output exceeded limit: worktree");
    if (nulResult.exitCode === 0) {
      return parseWorktreePorcelainFields(nulResult.stdout.split("\0"));
    }
    const unsupportedNul =
      nulResult.exitCode === 129 ||
      /unknown (?:switch|option)|usage:\s*git worktree list/i.test(nulResult.stderr);
    if (!unsupportedNul) {
      throw new Error(
        nulResult.stderr.trim() || `Git worktree command failed: worktree (${nulResult.exitCode})`,
      );
    }
    const lineOutput = await command(root, ["worktree", "list", "--porcelain"]);
    return parseWorktreePorcelainFields(lineOutput.replace(/\r\n/g, "\n").split("\n"));
  }
  async function workingTree(cwd: string, head: string) {
    const temporary = await mkdtemp(join(tmpdir(), "lcode-worktree-capture-"));
    const env = { GIT_INDEX_FILE: join(temporary, "index") };
    try {
      await command(cwd, ["read-tree", head], { env });
      await command(cwd, ["add", "-A", "--", "."], { env });
      return await command(cwd, ["write-tree"], { env });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  return {
    canonicalDirectory: (path) => realpath(path),
    run: (params) => port.run(params),
    command,
    inspect,
    listWorktrees,
    assertIdle,
    async resolveTarget(root, branch) {
      await command(root, ["check-ref-format", "--branch", branch]);
      const head = await command(root, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
      const matched = (await listWorktrees(root)).find((entry) => entry.branch === branch);
      if (matched) {
        const target = await inspect(matched.path);
        if (
          target.commonDirectory !== (await inspect(root)).commonDirectory ||
          target.branch !== branch ||
          target.head !== head
        )
          throw new Error("Target checkout changed while resolving the branch");
        return { head, path: target.root };
      }
      return { head };
    },
    async registered(root, path) {
      const entries = await listWorktrees(root);
      const normalized = resolve(path);
      try {
        // 根因：若 checkoutPath 自身被替换成指向原仓库的软链接，继续 canonicalMissingPath 会解析到原仓库并误判为已登记。
        // 修复依据：受管 worktree 叶目录自身绝不能是软链接；先拦截叶目录软链接，再对合法祖先软链接做规范化比对。
        if ((await lstat(normalized)).isSymbolicLink()) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (entries.some((entry) => entry.path === normalized)) return true;
      // 修复依据：远端祖先路径含软链接（如 /home -> /data/home）或 Windows 盘符大小写差异时，
      // 词法 resolve 可能与 Git 输出不同；按真实祖先规范化后再比对，避免误判未登记。
      const canonicalTarget = await canonicalMissingPath(normalized);
      const key = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
      const targetKey = key(canonicalTarget);
      for (const entry of entries) {
        if (key(await canonicalMissingPath(entry.path)) === targetKey) return true;
      }
      return false;
    },
    async snapshot(binding: WorktreeBinding, acknowledgeIgnored, includeIgnored = true) {
      const cwd = binding.checkoutPath;
      await assertIdle(cwd);
      const head = await command(cwd, ["rev-parse", "HEAD"]);
      const ignoredPaths = includeIgnored
        ? // 忽略目录整体省略，不逐文件枚举 node_modules；否则数十万个依赖文件会超过输出上限。
          (
            await command(cwd, [
              "ls-files",
              "--others",
              "--ignored",
              "--exclude-standard",
              "--directory",
              "-z",
            ])
          )
            .split("\0")
            .filter(Boolean)
        : [];
      if (ignoredPaths.length && !acknowledgeIgnored)
        throw new Error(
          `Archive omits ignored files; explicit acknowledgement required (${ignoredPaths.length})`,
        );
      if (
        (await command(cwd, ["ls-files", "--stage"]))
          .split("\n")
          .some((line) => line.startsWith("160000 "))
      ) {
        throw new Error("Archiving initialized or embedded submodules is not supported");
      }
      const indexTree = await command(cwd, ["write-tree"]);
      const temporary = await mkdtemp(join(tmpdir(), "lcode-worktree-snapshot-"));
      const env = { GIT_INDEX_FILE: join(temporary, "index") };
      try {
        await command(cwd, ["read-tree", head], { env });
        await command(cwd, ["add", "-A", "--", "."], { env });
        const tree = await command(cwd, ["write-tree"], { env });
        const commit = await command(cwd, ["commit-tree", tree, "-p", head], {
          stdin: "LCode worktree archive snapshot\n",
        });
        await command(cwd, ["update-ref", `refs/lcode/worktree-snapshots/${binding.id}`, commit]);
        // index tree 必须单独保持可达；工作文件快照可能没有暂存版本。
        const indexCommit = await command(cwd, ["commit-tree", indexTree, "-p", head], {
          stdin: "LCode worktree archive index\n",
        });
        await command(cwd, [
          "update-ref",
          `refs/lcode/worktree-indexes/${binding.id}`,
          indexCommit,
        ]);
        return { commit, indexTree, head, ignoredPaths, createdAt: new Date().toISOString() };
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
    async restoreFiles(binding) {
      if (!binding.snapshot) throw new Error("Worktree archive snapshot is missing");
      // 先把完整快照 materialize，再恢复真实 index，保留 unstaged/untracked 区别。
      await command(binding.checkoutPath, ["read-tree", "--reset", "-u", binding.snapshot.commit]);
      await command(binding.checkoutPath, ["read-tree", binding.snapshot.indexTree]);
    },
    async matchesSnapshot(binding, checkIgnored) {
      if (!binding.snapshot) return false;
      const cwd = binding.checkoutPath;
      const head = await command(cwd, ["rev-parse", "HEAD"]);
      if (
        head !== binding.snapshot.head ||
        (await command(cwd, ["write-tree"])) !== binding.snapshot.indexTree
      )
        return false;
      const expectedTree = await command(cwd, ["rev-parse", `${binding.snapshot.commit}^{tree}`]);
      if ((await workingTree(cwd, head)) !== expectedTree) return false;
      if (checkIgnored) {
        const ignored = (
          await command(cwd, [
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
          ])
        )
          .split("\0")
          .filter(Boolean)
          .sort();
        if (JSON.stringify(ignored) !== JSON.stringify([...binding.snapshot.ignoredPaths].sort()))
          return false;
      }
      return true;
    },
  };
}

export async function canonicalCheckoutPath(
  git: WorktreeGitPort,
  workspacePath: string,
  allowMissing = false,
): Promise<string> {
  let candidate: string;
  try {
    candidate = await realpath(workspacePath);
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT")
      return canonicalMissingPath(workspacePath);
    throw error;
  }
  let root: string;
  try {
    const result = await git.run({ cwd: candidate, args: ["rev-parse", "--show-toplevel"] });
    root = result.exitCode === 0 ? await realpath(result.stdout.trim()) : candidate;
  } catch (error) {
    if (!isGitUnavailableError(error)) throw error;
    // 普通对话也先取得 checkout writer；不能因未安装 Git 在消息落盘前中断。
    // 向上定位真实 .git 根，保证仓库内不同子目录仍共用原锁域，不绕过 writer 互斥。
    root = await checkoutRootWithoutGit(candidate);
  }
  if ((await lstat(root)).isSymbolicLink())
    throw new Error("Checkout root cannot be a symbolic link");
  return root;
}

async function checkoutRootWithoutGit(candidate: string): Promise<string> {
  let directory = candidate;
  while (true) {
    try {
      const marker = await lstat(join(directory, ".git"));
      if (marker.isDirectory() || marker.isFile()) return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) return candidate;
    directory = parent;
  }
}
