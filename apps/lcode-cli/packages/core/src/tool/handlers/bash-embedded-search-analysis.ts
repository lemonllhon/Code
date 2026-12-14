export interface BashAnalyzedCommandLike {
  readonly argv: readonly string[];
  readonly hasAssignmentPrefix?: boolean;
  readonly hasDynamicWords?: boolean;
  readonly hasRedirects?: boolean;
  readonly name: string;
  readonly operatorBefore?: string;
}

export function unwrapSimpleCommandWords(argv: readonly string[]): string[] {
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

const PIPED_POSIX_GREP_NO_VALUE_FLAGS = new Set([
  "-E",
  "-F",
  "-G",
  "-i",
  "-v",
  "-n",
  "-c",
  "-o",
  "-q",
  "-l",
  "-L",
  "-s",
  "-w",
  "-x",
  "-h",
  "-H",
  "-I",
  "-a",
  "--extended-regexp",
  "--fixed-strings",
  "--basic-regexp",
  "--ignore-case",
  "--invert-match",
  "--line-number",
  "--count",
  "--only-matching",
  "--quiet",
  "--silent",
  "--word-regexp",
  "--line-regexp",
  "--no-filename",
  "--with-filename",
  "--text",
]);

const PIPED_POSIX_GREP_VALUE_FLAGS = new Set([
  "-e",
  "-m",
  "-A",
  "-B",
  "-C",
  "--regexp",
  "--max-count",
  "--after-context",
  "--before-context",
  "--context",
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
      const isPiped = commandPart.operatorBefore === "|" || commandPart.operatorBefore === "|&";
      if (isPiped && isPipedStdinOnlyPosixGrep(words)) {
        return false;
      }
      return true;
    }
    return false;
  });
}
