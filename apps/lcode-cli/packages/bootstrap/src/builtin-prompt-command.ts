import { join } from "node:path";

const BUILTIN_PROMPT_COMMAND_PATTERN = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;

// 精确匹配只读整理/审查请求，避免把“整理候选规则时要……”这样的长期约定误判为查看请求。
const LEARN_REVIEW_REQUEST =
  /^(?:请?(?:整理|列出|总结|提炼|检查|审查|盘点)(?:(?:本次|当前|这次)(?:会话|对话|项目)?(?:中)?的?)?(?:(?:候选)?规则|提示词(?:与|和|、)?(?:项目设置|规则)?|项目设置|协同规则|组合规则|个人规则|配置)|(?:review|list|summarize|inspect|audit) (?:candidate rules|candidates|prompts?|rules?|project settings?|prompt config(?:uration)?))[。.!！]?$/iu;
const LEARN_REVIEW_FLAG = /^--review(?:\s+([\s\S]*))?$/iu;

interface ResolveLCodeBuiltinPromptCommandOptions {
  workingDirectory?: string;
}

export function resolveLCodeBuiltinPromptCommand(
  input: string,
  options: ResolveLCodeBuiltinPromptCommandOptions = {},
): string | undefined {
  const invocation = parseBuiltinPromptCommandInvocation(input);
  if (invocation?.name === "learn") {
    const reviewFlag = LEARN_REVIEW_FLAG.exec(invocation.args);
    const review =
      !invocation.args || reviewFlag !== null || LEARN_REVIEW_REQUEST.test(invocation.args);
    return [
      "You are running LCode's /learn command. With no scope, review the prompt library (groups, entries, versions and model bindings), project fallback and auto-apply settings, automatic rules (primary directory, project collaboration and personal global rules), and the participating member directory rules. With a scope, inspect only the requested scope.",
      review
        ? "This turn is read-only. Present recommendations and wait for the user to select the changes to save."
        : "A named scope or a request for review calls for recommendations only. If the user explicitly requests a change and its target and content are clear, inspect and adjust only that target. Ask when the target, wording or desired effect is ambiguous.",
      "Inspect actual sources before advising. For Host configuration use ManagePromptConfig with action inspect (it also returns current/available models for bindings, whether collaboration rules are supported for this project, member paths, and pending directory rule suggestions). If the tool is not visible, use ToolSearch for ManagePromptConfig and use the returned schema on the next model request. For directory rules, Read the exact AGENTS.md and applicable ancestors. Use this turn's accepted projectMemberId and path on the owning device. A single workspace defaults to its working directory.",
      "For each numbered suggestion give its category, target and scope, current value and source, proposed change, reason, and any equivalent or conflicting entry. Ground lasting rules in the user's statements. Exclude one-off tasks, quotes, tool output and assistant guesses as evidence of user intent. Report when no change is warranted.",
      "On an explicit change or later selection, save only the approved differences under normal permissions. Use ManagePromptConfig to create, update, archive, or group prompts, manage model bindings, update project fallback and auto-apply settings, and edit collaboration or personal rules. Keep cross-member coordination in the collaboration rule when supported; for single-directory projects put durable workspace rules in AGENTS.md. For independent directory rules use Read, Edit the matching passage, or Write a missing file. Preserve existing rules and inheritance for new local supplements. Re-read the same target to verify the saved result, and note when changes take effect (next model request when auto-apply is on for prompts; next user input for collaboration and directory rules).",
      "If an owner or tool is unavailable, identify the unread target. Report denied or failed changes. On version conflict refresh the source and confirm any revised proposal. Never bypass these controls using shell commands, backing files or another device.",
      ...(reviewFlag?.[1] ? [`Review scope:\n${reviewFlag[1]}`] : []),
      ...(!review ? [`Requested rule or scope:\n${invocation.args}`] : []),
    ].join("\n\n");
  }
  if (!invocation || invocation.name !== "init") {
    return undefined;
  }

  const workingDirectory = options.workingDirectory ?? process.cwd();
  return buildInitAgentsPrompt({
    args: invocation.args,
    targetPath: join(workingDirectory, "AGENTS.md"),
    workingDirectory,
  });
}

function parseBuiltinPromptCommandInvocation(input: string): { args: string; name: string } | null {
  const match = BUILTIN_PROMPT_COMMAND_PATTERN.exec(input.trim());
  if (!match?.[1]) {
    return null;
  }
  return {
    args: match[2]?.trim() ?? "",
    name: match[1].toLowerCase(),
  };
}

function buildInitAgentsPrompt(params: {
  args: string;
  targetPath: string;
  workingDirectory: string;
}): string {
  const additionalInstructions = params.args
    ? ["", "Additional user instructions supplied with /init:", "```text", params.args, "```"].join(
        "\n",
      )
    : "";

  return [
    "You are running LCode's built-in /init command.",
    "",
    "Your task is to create or update a concise workspace instruction file for future LCode agents.",
    "",
    "Target:",
    `- Workspace directory: ${params.workingDirectory}`,
    `- Instruction file: ${params.targetPath}`,
    `- Existing hidden instruction candidates: ${join(params.workingDirectory, ".lcode", "AGENTS.md")} and ${join(params.workingDirectory, ".agents", "AGENTS.md")}`,
    "- File name must be exactly AGENTS.md.",
    "- This command targets the current workspace only. Do not write ~/.lcode/AGENTS.md.",
    additionalInstructions,
    "",
    "Process:",
    "1. First check whether .lcode/AGENTS.md or .agents/AGENTS.md exists in the workspace. If either exists, tell the user they already have an instructions file, mention the path found, and stop without creating a new AGENTS.md.",
    "2. Inspect the repository before writing. Prefer Read, Glob, Grep, and safe Bash commands such as ls, find, git status, and package-manager script inspection.",
    "3. If AGENTS.md already exists, read it first and update it with Edit instead of replacing it wholesale.",
    "4. If AGENTS.md does not exist, create it at the workspace root.",
    "5. Keep the file practical and short enough for future agents to read quickly.",
    "6. Include only project-specific facts future LCode agents would otherwise miss.",
    "7. Ask the user only if a repository-specific decision cannot be inferred and would materially change the file.",
    "",
    "Recommended AGENTS.md content:",
    "- Repository purpose and major directories.",
    "- Build, typecheck, lint, and focused test commands discovered from the repo.",
    "- Architecture boundaries and layer rules that matter for edits.",
    "- Coding conventions, import/path rules, logging rules, UI/design rules, and platform compatibility constraints if present.",
    "- Known gotchas for desktop app, web, remote, stdio, protocols, or agent runtime if this repo has them.",
    "- Any documentation files that agents should read before changing sensitive areas.",
    "",
    "After creating or editing AGENTS.md, summarize the main sections you wrote and mention the file path.",
  ].join("\n");
}
