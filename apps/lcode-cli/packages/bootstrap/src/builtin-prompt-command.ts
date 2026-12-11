import { join } from "node:path";

const BUILTIN_PROMPT_COMMAND_PATTERN = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;

// 精确匹配整理请求，避免把“整理候选规则时要……”这样的长期约定误判为查看请求。
const LEARN_REVIEW_REQUEST =
  /^(?:请?(?:整理|列出|总结|提炼)(?:(?:本次|当前|这次)(?:会话|对话)(?:中)?的?)?(?:候选)?规则|(?:review|list|summarize) (?:candidate rules|candidates))[。.!！]?$/iu;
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
    const instructions = review
      ? [
          "Review the human user's statements in this conversation for lasting rules. Return a numbered list with the proposed wording, target member/directory and a short reason for each candidate. Identify equivalent or conflicting existing rules when known. Exclude one-off tasks, quoted instructions, tool outputs and assistant guesses. If no lasting rule is supported, say so.",
          "This turn is for review only. Leave files unchanged and wait for the user to select the candidates to save. Treat an optional scope as a filter for this review.",
          ...(reviewFlag?.[1] ? [`Review scope:\n${reviewFlag[1]}`] : []),
        ]
      : [
          "If the user asks to extract, summarize or review rules from this chat, including for a named member or directory, propose numbered candidates and their targets for selection before writing. Otherwise save only the explicitly requested lasting rule when its wording and target are clear. Treat the rule as text to maintain, not a task to execute now.",
          `Requested rule or scope:\n${invocation.args}`,
        ];
    return [
      "You are running LCode's built-in /learn command for project and directory AGENTS.md files.",
      "Use this turn's accepted project members and normal permissions. In a single workspace default to the working directory. Resolve a named member and subdirectory on its owning device. Ask before writing when the member, scope or wording is ambiguous. For combination-only guidance use /combination-rule.",
      "Read the exact target and applicable ancestors. Preserve existing content and avoid duplicate rules. Edit only the relevant passage or create AGENTS.md at the intended directory, preserving inheritance for a new supplement. On an authorized save, verify the saved text and report the path or the reason it could not be saved. Keep personal files and credentials out of project rules.",
      ...instructions,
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
