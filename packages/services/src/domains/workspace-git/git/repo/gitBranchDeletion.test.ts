import { gitDeleteBranchRequestSchema } from "@lcode/shared";
import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteLocalBranch } from "./gitBranchDeletion.js";
import type { GitCommandProvider } from "../providers/gitCommandProvider.js";

function fixture(options: { checkedOutPath?: string; hash?: string; unmerged?: boolean } = {}) {
  const commands: string[][] = [];
  const provider = {
    run: async ({ args }: { args: string[] }) => {
      commands.push(args);
      if (args[0] === "for-each-ref")
        return {
          exitCode: 0,
          stdout: `${options.hash ?? "a".repeat(40)}\0${options.checkedOutPath ?? ""}\n`,
          stderr: "",
        };
      if (args[0] === "merge-base")
        return { exitCode: options.unmerged ? 1 : 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  } as unknown as GitCommandProvider;
  return { commands, provider };
}
test("删除确认以真实 ref 版本和 worktree 占用作为门禁", async () => {
  for (const [options, code] of [
    [{ checkedOutPath: "/other/worktree" }, "in-use"],
    [{ hash: "b".repeat(40) }, "changed"],
    [{ unmerged: true }, "unmerged"],
  ] as const) {
    const { provider, commands } = fixture(options);
    const result = await deleteLocalBranch(provider, "/repo", "lcode/task-中文", "a".repeat(40));
    assert.deepEqual(result, { ok: false, code });
    assert.equal(
      commands.some((args) => args[0] === "branch"),
      false,
    );
  }
});
test("已合并中文分支使用安全 argv 删除，不强制、不切换", async () => {
  const { provider, commands } = fixture();
  assert.deepEqual(await deleteLocalBranch(provider, "/repo", "lcode/task-中文", "a".repeat(40)), {
    ok: true,
  });
  assert.deepEqual(commands.at(-1), ["branch", "-d", "--", "lcode/task-中文"]);
});
test("非法输入在任何 Git IO 之前拒绝", async () => {
  const { provider, commands } = fixture();
  assert.deepEqual(await deleteLocalBranch(provider, "/repo", "--help", "wrong"), {
    ok: false,
    code: "invalid",
  });
  assert.equal(commands.length, 0);
});

test("删除请求拒绝 force 和缺少确认版本的形状", () => {
  const input = {
    workspacePath: "/repo",
    branchName: "feature",
    expectedCommitHash: "a".repeat(40),
  };
  assert.equal(gitDeleteBranchRequestSchema.safeParse(input).success, true);
  assert.equal(gitDeleteBranchRequestSchema.safeParse({ ...input, force: true }).success, false);
  assert.equal(
    gitDeleteBranchRequestSchema.safeParse({ ...input, expectedCommitHash: undefined }).success,
    false,
  );
});

test("旧版 Git 不支持 %(worktreepath) 时回退 worktree list --porcelain 保持 in-use 门禁并支持安全删除", async () => {
  const hash = "c".repeat(40);
  const createLegacyProvider = (
    worktreeStdout: string,
    worktreeExitCode = 0,
    headRef = "refs/heads/main",
  ) => {
    const commands: string[][] = [];
    const provider = {
      run: async ({ args }: { args: string[] }) => {
        commands.push(args);
        if (args[0] === "for-each-ref" && args.some((arg) => arg.includes("%(worktreepath)"))) {
          return { exitCode: 128, stdout: "", stderr: "fatal: unknown field name: worktreepath\n" };
        }
        if (args[0] === "for-each-ref") {
          return { exitCode: 0, stdout: `${hash}\n`, stderr: "" };
        }
        if (args[0] === "worktree" && args[1] === "list") {
          return {
            exitCode: worktreeExitCode,
            stdout: worktreeStdout,
            stderr: worktreeExitCode ? "git: 'worktree' is not a git command" : "",
          };
        }
        if (args[0] === "symbolic-ref") {
          return { exitCode: 0, stdout: `${headRef}\n`, stderr: "" };
        }
        if (args[0] === "merge-base") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    } as unknown as GitCommandProvider;
    return { commands, provider };
  };

  // Occupied in another linked worktree -> must still return in-use without running git branch -d.
  const occupied = createLegacyProvider(
    "worktree /repo\nHEAD 1111\nbranch refs/heads/main\n\nworktree /wt\nHEAD 2222\nbranch refs/heads/feat-old\n\n",
  );
  assert.deepEqual(await deleteLocalBranch(occupied.provider, "/repo", "feat-old", hash), {
    ok: false,
    code: "in-use",
  });
  assert.equal(
    occupied.commands.some((args) => args[0] === "branch"),
    false,
  );

  // Not checked out anywhere -> succeeds via git branch -d.
  const free = createLegacyProvider("worktree /repo\nHEAD 1111\nbranch refs/heads/main\n\n");
  assert.deepEqual(await deleteLocalBranch(free.provider, "/repo", "feat-old", hash), {
    ok: true,
  });
  assert.deepEqual(free.commands.at(-1), ["branch", "-d", "--", "feat-old"]);

  // Ultra-old Git lacking worktree subcommand -> falls back to symbolic-ref HEAD and blocks deleting current branch.
  const ultraOld = createLegacyProvider("", 1, "refs/heads/feat-old");
  assert.deepEqual(await deleteLocalBranch(ultraOld.provider, "/repo", "feat-old", hash), {
    ok: false,
    code: "in-use",
  });
});
