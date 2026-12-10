import type {
  GitCommandExecutionResult,
  GitCommandProvider,
} from "../providers/gitCommandProvider.js";

const BRANCH_REF_FORMAT =
  "--format=%(refname:short)%00%(upstream:short)%00%(objectname)%00%(committerdate:unix)%00%(worktreepath)";
const LEGACY_BRANCH_REF_FORMAT =
  "--format=%(refname:short)%00%(upstream:short)%00%(objectname)%00%(committerdate:unix)";

/**
 * 读取本地分支 refs；当远端旧版 Git（< 2.23）不支持 %(worktreepath) 时回退兼容格式。
 */
export async function runListLocalBranchRefs(
  commandProvider: GitCommandProvider,
  repoRoot: string,
  limits: { timeoutMs: number; maxOutputBytes: number },
): Promise<GitCommandExecutionResult> {
  const result = await commandProvider.run({
    cwd: repoRoot,
    args: ["for-each-ref", "refs/heads", BRANCH_REF_FORMAT],
    ...limits,
  });
  // 根因：%(worktreepath) 需要 Git >= 2.23，旧版远端 Git 会报 unknown field name 导致基线分支列表失败。
  // 修复依据：仅在明确不支持 worktreepath 字段时回退兼容格式，保留分支选择能力。
  if (result.exitCode !== 0 && /unknown field name.*worktreepath/i.test(result.stderr)) {
    return commandProvider.run({
      cwd: repoRoot,
      args: ["for-each-ref", "refs/heads", LEGACY_BRANCH_REF_FORMAT],
      ...limits,
    });
  }
  return result;
}
