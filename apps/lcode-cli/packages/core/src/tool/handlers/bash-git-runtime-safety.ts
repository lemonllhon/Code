import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { gitBashPathToWindowsPath } from "@lcode/contracts";

export interface BashReadonlyRuntimeContext {
  workingDirectory?: string;
  workspaceRoot?: string;
}

export interface BashAnalyzedCommandLike {
  readonly argv: readonly string[];
  readonly hasAssignmentPrefix?: boolean;
  readonly hasDynamicWords?: boolean;
  readonly hasRedirects?: boolean;
  readonly name: string;
  readonly operatorBefore?: string;
}

export function analysisContainsGitCommand(
  commands: readonly BashAnalyzedCommandLike[],
): boolean {
  return commands.some((commandPart) => {
    const name = normalizedSimpleCommandName(commandPart.argv) ?? commandPart.name;
    return name === "git";
  });
}

export function analysisContainsPushdOrPopd(
  commands: readonly BashAnalyzedCommandLike[],
): boolean {
  return commands.some((commandPart) => {
    const words = unwrapSimpleCommandWords(commandPart.argv);
    const name = words[0] ?? commandPart.name;
    return name === "pushd" || name === "popd";
  });
}

export function analysisHasNonNoopDirectoryChange(
  commands: readonly BashAnalyzedCommandLike[],
  context?: BashReadonlyRuntimeContext,
): boolean {
  for (const commandPart of commands) {
    const words = unwrapSimpleCommandWords(commandPart.argv);
    const name = words[0] ?? commandPart.name;
    if (name === "pushd" || name === "popd") return true;
    if (name === "cd" && !isStaticSameWorkingDirectoryCd(commandPart, words, context)) {
      return true;
    }
  }
  return false;
}

const PIPED_POSIX_GREP_NO_VALUE_FLAGS = new Set([
  "-E", "-F", "-G", "-i", "-v", "-n", "-c", "-o", "-q", "-l", "-L", "-s", "-w", "-x", "-h", "-H", "-I", "-a",
  "--extended-regexp", "--fixed-strings", "--basic-regexp", "--ignore-case", "--invert-match",
  "--line-number", "--count", "--only-matching", "--quiet", "--silent", "--word-regexp",
  "--line-regexp", "--no-filename", "--with-filename", "--text",
]);

const PIPED_POSIX_GREP_VALUE_FLAGS = new Set([
  "-e", "-m", "-A", "-B", "-C", "--regexp", "--max-count", "--after-context", "--before-context", "--context",
]);

function isPipedStdinOnlyPosixGrep(words: readonly string[]): boolean {
  let patternConsumed = false;
  let afterDoubleDash = false;
  for (let i = 1; i < words.length; i += 1) {
    const arg = words[i];
    if (!arg) continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (PIPED_POSIX_GREP_NO_VALUE_FLAGS.has(arg)) continue;
      if (PIPED_POSIX_GREP_VALUE_FLAGS.has(arg)) {
        if (arg === "-e" || arg === "--regexp") patternConsumed = true;
        i += 1;
        if (i >= words.length) return false;
        continue;
      }
      if (/^-(?:regexp|max-count|after-context|before-context|context)=/u.test(`-${arg}`)) {
        if (arg.startsWith("--regexp=")) patternConsumed = true;
        continue;
      }
      if (/^-[EFGivncoqlLswxhHIa]+$/u.test(arg)) continue;
      if (/^-[mABC]\d+$/u.test(arg)) continue;
      return false;
    }
    if (!patternConsumed) {
      patternConsumed = true;
      continue;
    }
    // Second positional argument is a file/directory operand -> needs embedded-search ignore rules
    return false;
  }
  return patternConsumed;
}

/**
 * 原因：旧实现无条件将所有含 `find`/`grep` 命令名的脚本判为依赖嵌入式搜索 Shell 函数，
 * 把 Windows Git Bash 下的 `find`（Windows 本不注入 bfs 包装）与管道下游仅过滤 stdin 的 `| grep` 全部误杀出快速通道；
 * 修复依据：按方言区分 `find` 包装，并对管道下游无文件位置参数的标准 POSIX `grep` 放行。
 */
export function analysisContainsEmbeddedSearchShellFunction(
  commands: readonly BashAnalyzedCommandLike[],
  options?: { shellDialect?: string },
): boolean {
  const wrapsFind = options?.shellDialect !== "git-bash";
  return commands.some((commandPart) => {
    const words = unwrapSimpleCommandWords(commandPart.argv);
    const name = words[0] ?? commandPart.name;
    if (name === "find") return wrapsFind;
    if (name === "grep") {
      const isPiped =
        commandPart.operatorBefore === "|" || commandPart.operatorBefore === "|&";
      if (isPiped && isPipedStdinOnlyPosixGrep(words)) {
        return false;
      }
      return true;
    }
    return false;
  });
}

export function analysisContainsGitAndDirectoryChange(
  commands: readonly BashAnalyzedCommandLike[],
  context?: BashReadonlyRuntimeContext,
): boolean {
  // 原因：模型常在命令开头附带指向当前工作目录的冗余 `cd <cwd>`（含 Windows Git Bash `/e/...`），
  // 若不做同目录无副作用归一化，整条 `cd <cwd> && git ...` 会失去只读并发与 lcode-execd 直通资格；
  // 修复依据：仅当所有目录切换均为指向当前已校验 workingDirectory 的静态字面量 `cd` 时才视为未切目录，
  // 任何跨目录 `cd`、`cd -`、动态展开或 `pushd`/`popd` 仍拦截以防加载未受信目录的 Git hooks/config。
  return (
    analysisContainsGitCommand(commands) &&
    analysisHasNonNoopDirectoryChange(commands, context)
  );
}

function isStaticSameWorkingDirectoryCd(
  commandPart: BashAnalyzedCommandLike,
  unwrappedWords: readonly string[],
  context?: BashReadonlyRuntimeContext,
): boolean {
  if (
    commandPart.hasDynamicWords ||
    commandPart.hasRedirects ||
    commandPart.hasAssignmentPrefix
  ) {
    return false;
  }
  const cwd = context?.workingDirectory;
  if (!cwd || !isAbsolute(cwd)) return false;

  let targetArg: string | undefined;
  if (unwrappedWords.length === 2) {
    targetArg = unwrappedWords[1];
  } else if (unwrappedWords.length === 3 && unwrappedWords[1] === "--") {
    targetArg = unwrappedWords[2];
  }
  if (!targetArg || targetArg === "-" || targetArg.startsWith("-") || targetArg.startsWith("~")) {
    return false;
  }

  const hostTarget =
    process.platform === "win32" && targetArg.startsWith("/")
      ? gitBashPathToWindowsPath(targetArg)
      : targetArg;
  const resolvedCwd = normalizeLogicalPath(resolve(cwd));
  const resolvedTarget = normalizeLogicalPath(
    isAbsolute(hostTarget) ? resolve(hostTarget) : resolve(cwd, hostTarget),
  );
  if (resolvedCwd !== resolvedTarget) return false;

  const cwdCanonical = canonicalPath(cwd);
  const targetCanonical = canonicalPath(
    isAbsolute(hostTarget) ? resolve(hostTarget) : resolve(cwd, hostTarget),
  );
  return Boolean(cwdCanonical && targetCanonical && cwdCanonical === targetCanonical);
}

function normalizeLogicalPath(value: string): string {
  const normalized =
    process.platform === "win32" ? value.replace(/\\/g, "/").toLowerCase() : value;
  return normalized.length > 1 && normalized.endsWith("/")
    ? normalized.replace(/\/+$/, "")
    : normalized;
}

function unwrapSimpleCommandWords(argv: readonly string[]): string[] {
  let words = [...argv];
  for (;;) {
    if (words[0] === "command") {
      let index = 1;
      while (words[index] !== undefined && /^-p+$/.test(words[index] ?? "")) index += 1;
      if (words[index] === "--") index += 1;
      if (index >= words.length || words[index]?.startsWith("-")) return [words[0]];
      words = words.slice(index);
      continue;
    }
    if (words[0] === "builtin") {
      const index = words[1] === "--" ? 2 : 1;
      if (index >= words.length) return [words[0]];
      words = words.slice(index);
      continue;
    }
    if (words[0] === "noglob") {
      if (words.length <= 1) return [words[0]];
      words = words.slice(1);
      continue;
    }
    return words;
  }
}

function normalizedSimpleCommandName(argv: readonly string[]): string | undefined {
  return unwrapSimpleCommandWords(argv)[0];
}

type GitDirectoryState = "none" | "trusted" | "unsafe";

const MAX_GITDIR_FILE_BYTES = 32 * 1024;

export function isGitRuntimeContextUnsafe(
  context: BashReadonlyRuntimeContext | undefined,
): boolean {
  const cwd = context?.workingDirectory;
  if (!cwd || !isAbsolute(cwd)) return true;

  const cwdCanonical = canonicalPath(cwd);
  if (!cwdCanonical) return true;

  const cwdDotGit = classifyDotGitDirectory(cwd, cwdCanonical);
  if (cwdDotGit === "trusted") return false;
  if (cwdDotGit === "unsafe") return true;

  let current = cwd;
  for (;;) {
    if (hasBareGitIndicators(current)) return true;

    const parent = dirname(current);
    if (parent === current) return false;

    const parentState = classifyDotGitDirectory(parent, cwdCanonical);
    if (parentState === "trusted") return false;
    if (parentState === "unsafe") return true;
    current = parent;
  }
}

function classifyDotGitDirectory(directory: string, cwdCanonical: string): GitDirectoryState {
  const dotGitPath = join(directory, ".git");
  try {
    const dotGitStat = lstatSync(dotGitPath);
    if (dotGitStat.isSymbolicLink()) {
      const target = readFileSystemLinkTarget(dotGitPath, directory);
      return target ? classifyGitDirTarget(target, cwdCanonical) : "unsafe";
    }
    if (dotGitStat.isFile()) {
      if (dotGitStat.size > MAX_GITDIR_FILE_BYTES) return "unsafe";
      const content = readFileSync(dotGitPath, "utf8");
      if (content.includes("\0")) return "unsafe";
      if (!content.startsWith("gitdir: ")) return "unsafe";
      const targetText = content.slice("gitdir: ".length).replace(/[\r\n]+$/, "");
      return classifyGitDirTarget(
        isAbsolute(targetText) ? targetText : join(directory, targetText),
        cwdCanonical,
      );
    }
    if (dotGitStat.isDirectory()) return hasTrustedGitDirectory(dotGitPath) ? "trusted" : "unsafe";
  } catch (error) {
    // 只有确实缺少标记才能继续向父目录找；权限或 IO 错误不能证明当前仓库安全。
    return isMissing(error) ? "none" : "unsafe";
  }
  return "unsafe";
}

function classifyGitDirTarget(target: string, cwdCanonical: string): GitDirectoryState {
  const targetCanonical = canonicalPath(target);
  if (!targetCanonical) return "unsafe";
  if (pathIsSameOrInside(targetCanonical, cwdCanonical)) return "unsafe";
  if (!pathHasGitSegment(targetCanonical)) return "unsafe";
  return hasValidGitHead(target) ? "trusted" : "unsafe";
}

function readFileSystemLinkTarget(path: string, directory: string): string | undefined {
  try {
    const target = readlinkSync(path);
    return isAbsolute(target) ? target : join(directory, target);
  } catch {
    return undefined;
  }
}

function hasTrustedGitDirectory(directory: string): boolean {
  if (!hasValidGitHead(directory)) return false;
  try {
    for (const child of ["objects", "refs"]) {
      const childPath = join(directory, child);
      if (!statSync(childPath).isDirectory()) return false;
      accessSync(childPath, constants.X_OK);
    }
    try {
      statSync(join(directory, "commondir"));
      return false;
    } catch (error) {
      return isMissing(error);
    }
  } catch {
    return false;
  }
}

function hasValidGitHead(directory: string): boolean {
  try {
    const headPath = join(directory, "HEAD");
    const headStat = lstatSync(headPath);
    if (!headStat.isFile() || headStat.size > 4096) return false;
    const head = readFileSync(headPath, "utf8").slice(0, 255);
    return /^ref:[ \t]*refs\//.test(head) || /^[0-9a-f]{40}([0-9a-f]{24})?[ \t\n\r]*$/.test(head);
  } catch {
    return false;
  }
}

function hasBareGitIndicators(directory: string): boolean {
  const headPath = join(directory, "HEAD");
  try {
    const head = lstatSync(headPath);
    if (head.isFile() || head.isSymbolicLink()) return true;
  } catch (error) {
    if (!isMissing(error)) return true;
  }
  return ["objects", "refs"].some((child) => pathExists(join(directory, child)));
}

function canonicalPath(path: string): string | undefined {
  try {
    return normalizeCanonicalPath(realpathSync.native(resolve(path)));
  } catch {
    return undefined;
  }
}

function normalizeCanonicalPath(path: string): string {
  return process.platform === "win32" ? path.replace(/\\/g, "/").toLowerCase() : path;
}

function pathIsSameOrInside(path: string, base: string): boolean {
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return path === base || path.startsWith(normalizedBase);
}

function pathHasGitSegment(path: string): boolean {
  return path.split(/[\\/]+/).some((segment) => segment.toLowerCase() === ".git");
}

function pathExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    return !isMissing(error);
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}
