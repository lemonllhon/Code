import type {
  GitCommandExecutionResult,
  GitCommandProvider,
} from "../providers/gitCommandProvider.js";

function isUnsupportedGitSwitchResult(result: GitCommandExecutionResult): boolean {
  return result.exitCode !== 0 && /'switch' is not a git command/i.test(result.stderr);
}

/**
 * 切换已有本地分支；远端旧版 Git（< 2.23）不支持 git switch 时，先核验 refs/heads/<branch>
 * 保持 --no-guess 语义，再回退到 git checkout。
 */
export async function runSwitchBranch(
  commandProvider: GitCommandProvider,
  repoRoot: string,
  branchName: string,
  limits: { timeoutMs: number; maxOutputBytes: number },
): Promise<GitCommandExecutionResult> {
  const result = await commandProvider.run({
    cwd: repoRoot,
    args: ["switch", "--no-guess", branchName],
    ...limits,
  });
  if (!isUnsupportedGitSwitchResult(result)) {
    return result;
  }

  // 根因：git switch 需要 Git >= 2.23，旧版远端（如 Ubuntu 18.04 / Debian 10）会报 switch 非法子命令。
  // 修复依据：先校验本地分支 ref 存在再执行 git checkout，避免旧版 checkout 自动跟踪远端或分离 HEAD。
  const verify = await commandProvider.run({
    cwd: repoRoot,
    args: ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
    ...limits,
  });
  if (verify.exitCode !== 0) {
    return {
      ...verify,
      exitCode: 1,
      stdout: "",
      stderr: `fatal: invalid reference: ${branchName}`,
    };
  }
  return commandProvider.run({
    cwd: repoRoot,
    args: ["checkout", branchName],
    ...limits,
  });
}

/**
 * 创建并切换到新本地分支；远端旧版 Git（< 2.23）不支持 git switch 时回退到 git checkout -b，
 * 并显式阻断以 '-' 开头的 startPoint 选项注入。
 */
export async function runCreateBranchAndSwitch(
  commandProvider: GitCommandProvider,
  repoRoot: string,
  branchName: string,
  startPoint: string | undefined,
  limits: { timeoutMs: number; maxOutputBytes: number },
): Promise<GitCommandExecutionResult> {
  // startPoint 可能来自外部输入；如果值本身以 `-` 开头，
  // Git 会把它继续当成 switch 的选项解析，而不是起始引用。
  // 这里显式插入 `--` 终止选项解析，确保后面的值始终按位置参数处理。
  const result = await commandProvider.run({
    cwd: repoRoot,
    args: startPoint
      ? ["switch", "--no-guess", "-c", branchName, "--", startPoint]
      : ["switch", "--no-guess", "-c", branchName],
    ...limits,
  });
  if (!isUnsupportedGitSwitchResult(result)) {
    return result;
  }

  if (startPoint) {
    if (startPoint.startsWith("-")) {
      return {
        ...result,
        exitCode: 1,
        stdout: "",
        stderr: `fatal: invalid reference: ${startPoint}`,
      };
    }
    const verified = await commandProvider.run({
      cwd: repoRoot,
      args: ["rev-parse", "--verify", `${startPoint}^{commit}`],
      ...limits,
    });
    if (verified.exitCode !== 0) {
      return {
        ...verified,
        exitCode: 1,
        stdout: "",
        stderr: `fatal: invalid reference: ${startPoint}`,
      };
    }
    return commandProvider.run({
      cwd: repoRoot,
      args: ["checkout", "-b", branchName, startPoint],
      ...limits,
    });
  }

  return commandProvider.run({
    cwd: repoRoot,
    args: ["checkout", "-b", branchName],
    ...limits,
  });
}
