import { analyzeBashCommand } from "../../tool/handlers/bash-command-parser.js";
import { projectPathApi, selectProjectToolMember } from "../../tool/project-routing.js";
import type { ProjectContextSnapshot } from "@lcode/shared";
import type { ModelToolCall, ToolExecutionResult } from "../deps.js";

const WINDOW_SIZE = 8;
const MIN_READING_STEPS = 6;
const MIN_REVISITS = 4;
const MAX_CALLS_PER_STEP = 24;
const MAX_COMMAND_CHARS = 2500;
// 只识别简单的字面量 Node 读取。动态目标、写操作和未知调用不参与判定。
const NODE_READ =
  /^(?:(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*require\(["'](?:node:)?fs["']\)|import\s+([A-Za-z_]\w*)\s+from\s+["']node:fs["'])\s*;\s*(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\.readFileSync\(\s*(["'])([^"'\\\r\n]+)\5\s*,\s*["']utf-?8["']\s*\)\s*;\s*console\.log\(\s*([A-Za-z_]\w*)(?:\.slice\(\s*-?\d+\s*(?:,\s*-?\d+\s*)?\))?\s*\)\s*;?\s*$/u;

type Target = { key: string; range?: [number, number]; revision?: string };
interface Step {
  ids: string[];
  targets: Target[];
  revisited: boolean;
}
export interface FileInvestigation {
  steps?: Step[];
  reminded?: boolean;
  pending?: string;
}
interface Scope {
  cwd: string;
  identity?: string;
  project?: ProjectContextSnapshot;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function shellRead(command: string, cwd: string, stableCwd: boolean): string | undefined {
  if (command.length > MAX_COMMAND_CHARS || !/^\s*(?:cd|node|cat|get-content)\b/i.test(command))
    return;
  const parsed = analyzeBashCommand(command);
  if (
    parsed.hasParseErrors ||
    parsed.hasRedirects ||
    parsed.hasDynamicWords ||
    parsed.hasUnsupportedSyntax
  )
    return;
  let commands = parsed.commands;
  if (commands.length === 2) {
    const first = commands[0]!;
    if (first.name.toLowerCase() !== "cd" || first.argv.length !== 2) return;
    const directory = first.argv[1]!;
    const api = projectPathApi(cwd);
    if (
      !api.isAbsolute(directory) ||
      !["sequence", "&&"].includes(commands[1]!.operatorBefore ?? "")
    )
      return;
    cwd = api.normalize(directory);
    stableCwd = true;
    commands = commands.slice(1);
  }
  if (commands.length !== 1) return;
  const [tool, ...args] = commands[0]!.argv;
  const executable = tool?.toLowerCase();
  let file: string | undefined;
  if (executable === "cat" || executable === "get-content") {
    const operands =
      executable === "get-content" && args[0]?.toLowerCase() === "-literalpath"
        ? args.slice(1)
        : args;
    if (operands.length === 1 && !/^-|[*?[\]]/.test(operands[0]!)) file = operands[0];
  } else if (executable === "node") {
    if (args[0] === "--input-type=module") args.shift();
    const match = args.length === 2 && args[0] === "-e" ? NODE_READ.exec(args[1]!.trim()) : null;
    if (match && (match[1] ?? match[2]) === match[4] && match[3] === match[7]) file = match[6];
  }
  if (!file) return;
  const api = projectPathApi(cwd);
  return api.isAbsolute(file)
    ? api.normalize(file)
    : stableCwd
      ? api.resolve(cwd, file)
      : undefined;
}

function observedTarget(
  call: ModelToolCall,
  result: ToolExecutionResult,
  scope: Scope,
): Target | undefined {
  if (!result.success || result.serialization?.truncated) return;
  const input = record(call.input);
  const output = record(result.output);
  if (!input || !output) return;
  let member;
  try {
    if (scope.project) member = selectProjectToolMember(scope.project, input);
  } catch {
    return;
  }
  const cwd = member?.workspacePath ?? scope.cwd;
  let path: string | undefined;
  let range: Target["range"];
  if (call.name === "Read") {
    if (
      typeof output.filePath !== "string" ||
      !["text", "file_unchanged"].includes(String(output.type))
    )
      return;
    path = output.filePath;
    if (output.type === "text") {
      if (!output.content || output.truncated || output.truncatedByTokenCap) return;
      if (typeof output.startLine === "number" && typeof output.numLines === "number")
        range = [output.startLine, output.startLine + output.numLines - 1];
    } else if (
      typeof result.readFileStateMetadata?.offset === "number" &&
      typeof result.readFileStateMetadata.limit === "number"
    ) {
      const { offset, limit } = result.readFileStateMetadata;
      range = [offset, offset + limit - 1];
    }
  } else if (
    call.name === "Bash" &&
    typeof input.command === "string" &&
    output.exitCode === 0 &&
    typeof output.stdout === "string" &&
    output.stdout.trim() &&
    !output.stdoutTruncated &&
    !output.stderr
  ) {
    const explicitCwd =
      typeof input.cwd === "string" && projectPathApi(cwd).isAbsolute(input.cwd)
        ? input.cwd
        : undefined;
    path = shellRead(input.command, explicitCwd ?? cwd, !scope.project || !!explicitCwd);
  }
  if (!path) return;
  const api = projectPathApi(path);
  if (!api.isAbsolute(path)) return;
  const canonical = api.normalize(path);
  return {
    key: JSON.stringify([
      (member ? member.workspaceIdentity?.trim() : scope.identity?.trim()) || "local",
      member?.memberId ?? null,
      api.sep === "\\" ? canonical.toLowerCase() : canonical,
    ]),
    range,
    revision: result.readFileStateMetadata?.revisionId,
  };
}

function isRevisit(previous: Target, next: Target): boolean {
  if (previous.revision && next.revision && previous.revision !== next.revision) return false;
  return (
    !previous.range ||
    !next.range ||
    (next.range[0] >= previous.range[0] && next.range[1] <= previous.range[1])
  );
}

export function observeFileInvestigation(
  state: FileInvestigation,
  calls: readonly ModelToolCall[],
  results: readonly ToolExecutionResult[],
  scope: Scope,
): string | undefined {
  const window = (state.steps ??= []);
  // 成功的文件改动进入新的调查阶段。未知 Shell 命令和失败不会清除已发出的提醒。
  if (
    results.some(
      (result) => result.success && (result.toolName === "Edit" || result.toolName === "Write"),
    )
  ) {
    window.length = 0;
    state.reminded = false;
    return;
  }
  const seen = new Set(window.flatMap((step) => step.ids));
  const completed = new Map(results.map((result) => [result.toolCallId, result]));
  const targets = new Map<string, Target>();
  const ids: string[] = [];
  for (const call of calls.slice(0, MAX_CALLS_PER_STEP)) {
    const result = completed.get(call.id);
    if (seen.has(call.id) || !result) continue;
    seen.add(call.id);
    ids.push(call.id);
    if (call.name !== "Read" && call.name !== "Bash") continue;
    const target = observedTarget(call, result, scope);
    if (target) targets.set(target.key, target);
  }
  if (!ids.length) return;
  const revisited =
    targets.size > 0 &&
    [...targets.values()].every((target) => {
      const previous = window
        .findLast((step) => step.targets.some((old) => old.key === target.key))
        ?.targets.find((old) => old.key === target.key);
      return !!previous && isRevisit(previous, target);
    });
  window.push({ ids, targets: [...targets.values()], revisited });
  if (window.length > WINDOW_SIZE) window.shift();
  const readingSteps = window.filter((step) => step.targets.length).length;
  const revisitingSteps = window.filter((step) => step.revisited).length;
  if (
    state.reminded ||
    !revisited ||
    readingSteps < MIN_READING_STEPS ||
    revisitingSteps < MIN_REVISITS
  )
    return;
  state.reminded = true;
  return (
    "Reading review: " +
    revisitingSteps +
    " recent tool steps revisited files already accessed. Use available evidence to answer or proceed when sufficient. If more work is needed, briefly tell the user what you confirmed and what remains, then batch independent lookups. Continue any required full read, pagination or verification."
  );
}
