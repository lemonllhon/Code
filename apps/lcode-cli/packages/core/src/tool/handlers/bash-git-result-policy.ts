import { CoreErrorType, createCoreError } from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { analyzeBashCommand, type BashCommandInvocation } from "./bash-command-parser.js";
import { unwrapSimpleCommandWords } from "./bash-embedded-search-analysis.js";
import { gitSemanticSubcommandIndex, gitSemanticSubcommandName } from "./bash-semantics.js";

const GIT_EXECUTABLE = /(?:^|[/\\])git(?:\.exe)?$/i;
const CHECKOUT_FILE_OPTIONS = new Set(["-p", "--patch", "-2", "--ours", "-3", "--theirs"]);
const WRAPPER_OPTIONS_WITH_VALUE = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-s",
  "--signal",
  "-k",
  "--kill-after",
]);

export function assertBashGitPolicy(
  command: string,
  context: Pick<ToolExecutionContext, "toolCallId" | "isManagedWorktree">,
  toolName: string,
) {
  const analysis = assertGitNetworkResultVisible(command);
  // 切走或重命名登记分支会使下一轮输入失去有效绑定。整条命令必须在派发前检查，
  // 包括 && 后面的命令；外部进程或任意脚本造成的漂移仍由 Host 校验。
  if (context.isManagedWorktree && analysis.commands.some(changesWorktreeBranch)) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      "This managed worktree must stay on its bound branch. No commands in this tool call ran. Continue on the current branch. To create a branch without switching, use git branch <name> HEAD. To restore files, use git checkout -- <paths>.",
      { context: { toolName, toolCallId: context.toolCallId }, recoverable: true },
    );
  }
}

function directGitCommand(command: BashCommandInvocation): string[] | undefined {
  const words = unwrapSimpleCommandWords(command.argv);
  let start = 0;
  // 只取包装器实际执行的命令位置，不能把 timeout 10 echo git switch main 当成切分支。
  while (words[start] === "env" || words[start] === "timeout") {
    const wrapper = words[start++];
    while (words[start]?.startsWith("-")) {
      const option = words[start++]!;
      if (option === "--") break;
      if (WRAPPER_OPTIONS_WITH_VALUE.has(option)) start++;
    }
    if (wrapper === "timeout") start++;
    else while (/^[A-Za-z_]\w*=/.test(words[start] ?? "")) start++;
  }
  return GIT_EXECUTABLE.test(words[start] ?? "") ? words.slice(start) : undefined;
}

function changesWorktreeBranch(command: BashCommandInvocation): boolean {
  const argv = directGitCommand(command);
  if (!argv) return false;
  const index = gitSemanticSubcommandIndex(argv);
  if (index < 0 || argv.slice(1, index).includes("--help")) return false;
  const args = argv.slice(index + 1);
  const separator = args.indexOf("--");
  const options = separator < 0 ? args : args.slice(0, separator);
  if (options.includes("--help") || options.includes("-h")) return false;
  switch (argv[index]) {
    case "switch":
      return true;
    case "branch":
      return options.some((arg) => arg === "--move" || /^-[fvq]*[mM]/.test(arg));
    case "symbolic-ref":
      return args.at(-2) === "HEAD";
    case "checkout": {
      // 单一名称可能是分支，也可能是文件。明确的路径检出不改 HEAD，末尾空的 -- 仍可切分支。
      if (separator >= 0 && separator + 1 < args.length) return false;
      if (options.some((arg) => /^(?:-[^-]*[bBd]|--orphan|--detach)/.test(arg))) return true;
      if (
        options.some(
          (arg) => CHECKOUT_FILE_OPTIONS.has(arg) || /^--pathspec-from-file(?:=|$)/.test(arg),
        )
      )
        return false;
      const targets = options.filter((arg) => arg === "-" || !arg.startsWith("-"));
      return targets.length === 1 && !/^(?:\.{1,2}(?:\/|$)|\/)/.test(targets[0]!);
    }
    default:
      return false;
  }
}

/** 仅阻止静态可识别的吞错写法；不解析/改写任意脚本或更改全局 Shell 语义。 */
export function assertGitNetworkResultVisible(command: string) {
  const analysis = analyzeBashCommand(command);
  const network = analysis.commands.findIndex((c) => {
    const index = GIT_EXECUTABLE.test(c.name)
      ? 0
      : ["timeout", "env", "command"].includes(c.name)
        ? c.argv.findIndex((a) => GIT_EXECUTABLE.test(a))
        : -1;
    return (
      index >= 0 &&
      ["fetch", "push", "ls-remote"].includes(gitSemanticSubcommandName(c.argv.slice(index)) ?? "")
    );
  });
  if (network < 0) return analysis;
  const after = analysis.commands.slice(network + 1);
  const risky =
    analysis.commands[network]!.hasRedirects ||
    after.some((c) => c.operatorBefore !== "&&") ||
    analysis.hasDynamicWords ||
    analysis.hasParseErrors;
  if (risky)
    throw new Error(
      "Git network errors and exit codes must remain visible. Use separate Git tool fetch/push/ls-remote calls; do not pipe, discard errors, or append commands that mask failure. No part of this command was executed.",
    );
  return analysis;
}
