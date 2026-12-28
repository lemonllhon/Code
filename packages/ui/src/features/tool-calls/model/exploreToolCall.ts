import { resolveToolCallIdentity } from "./toolIdentity.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitCommandSegments(command: string): string[] {
  const outer = splitUnquoted(command, ["&&", "||", "\n"]);
  const segments: string[] = [];
  for (const part of outer) {
    // 原因：for/while 循环体自身包含 `; do ...; done`，若直接按 `;` 拆段会把循环拆碎导致误判。
    if (SHELL_LOOP_RE.test(part) && /\bdo\b/.test(part) && /\bdone\b/.test(part)) {
      segments.push(part);
      continue;
    }
    segments.push(...splitUnquoted(part, [";"]));
  }
  return segments;
}

function unwrapShellCommand(command: string): string {
  const trimmed = command.trim();
  const stripWrappingQuotes = (value: string) => {
    const normalized = value.trim();
    if (
      (normalized.startsWith('"') && normalized.endsWith('"')) ||
      (normalized.startsWith("'") && normalized.endsWith("'"))
    ) {
      return normalized.slice(1, -1).trim();
    }
    return normalized;
  };
  const shellCommandMatch = trimmed.match(/^(?:\/bin\/)?(?:zsh|bash|sh)\s+-lc\s+([\s\S]+)$/i);
  if (shellCommandMatch?.[1]) {
    return stripWrappingQuotes(shellCommandMatch[1]);
  }

  const powershellCommandMatch = trimmed.match(
    /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b[\s\S]*?\s-(?:command|c)\s+([\s\S]+)$/i,
  );
  if (powershellCommandMatch?.[1]) {
    return stripWrappingQuotes(powershellCommandMatch[1]);
  }

  return trimmed;
}

function normalizeCommandCandidate(candidate: string): string[] {
  const unwrapped = unwrapShellCommand(candidate);
  if (unwrapped.length === 0) {
    return [];
  }

  return splitCommandSegments(unwrapped);
}

function extractToolCommands(input: unknown): string[] {
  const commandCandidates: string[] = [];

  const collectFromValue = (value: unknown) => {
    if (typeof value === "string") {
      const command = value.trim();
      if (command.length > 0) {
        commandCandidates.push(command);
      }
      return;
    }

    if (!Array.isArray(value)) {
      return;
    }

    if (value.every((item) => typeof item === "string")) {
      const commandParts = value as string[];
      const shellCommandIndex = commandParts.findIndex((part) => part === "-lc");
      if (shellCommandIndex >= 0 && typeof commandParts[shellCommandIndex + 1] === "string") {
        const shellCommand = commandParts[shellCommandIndex + 1]!.trim();
        if (shellCommand.length > 0) {
          commandCandidates.push(shellCommand);
          return;
        }
      }

      const joinedCommand = commandParts.join(" ").trim();
      if (joinedCommand.length > 0) {
        commandCandidates.push(joinedCommand);
      }
      return;
    }

    for (const item of value) {
      if (!isPlainRecord(item)) {
        continue;
      }

      const parsedCommand = item.cmd;
      if (typeof parsedCommand === "string" && parsedCommand.trim().length > 0) {
        commandCandidates.push(parsedCommand.trim());
      }
    }
  };

  collectFromValue(input);

  if (!isPlainRecord(input)) {
    return Array.from(
      new Set(commandCandidates.flatMap((candidate) => normalizeCommandCandidate(candidate))),
    );
  }

  for (const key of ["command", "cmd", "script", "parsed_cmd"] as const) {
    collectFromValue(input[key]);
  }

  return Array.from(
    new Set(commandCandidates.flatMap((candidate) => normalizeCommandCandidate(candidate))),
  );
}

function splitUnquoted(input: string, delimiters: readonly string[]): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const matched = delimiters.find((delimiter) => input.startsWith(delimiter, i));
    if (matched) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
      i += matched.length - 1;
      continue;
    }
    current += ch;
  }
  const trimmed = current.trim();
  if (trimmed.length > 0) parts.push(trimmed);
  return parts;
}

function stripCommandPreamble(stage: string): string {
  return stage
    .trim()
    .replace(/^(?:(?:env|command)\s+|[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/u, "");
}

const SETUP_ONLY_SEGMENT_RE = /^(?:cd|pushd|popd|export|unset|set|echo|printf|true|:)(?:\s|$)/;
const ENV_ASSIGNMENT_ONLY_RE = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)$/;
// 原因：旧正则带 /i 且不限命令位，把 --source=HEAD、2>&1 | tail -25 及含 git diff 的构建/测试命令误判为 Explore。
// 修复依据：POSIX 小写只读工具区分大小写并锚定命令位；PowerShell 读 cmdlet 在命令位忽略大小写；
// 管道过滤器仅在首段已确认只读后放行，避免 node/pnpm 等命令尾接 | tail 被误归为「查阅」。
const POSIX_READ_PRIMARY_RE =
  /^(?:rg|grep|egrep|fgrep|ripgrep|find|ls|cat|head|tail|wc|stat|pwd|which|readlink|tree|sed\s+-n|git\s+(?:status|log|show|diff|grep|rev-parse))(?:\s|$)/;
const POSIX_PIPE_FILTER_RE =
  /^(?:rg|grep|egrep|fgrep|ripgrep|head|tail|wc|cut|sort|uniq|sed\s+-n|awk|tr)(?:\s|$)/;
const POWERSHELL_READ_CMDLET_RE =
  /^(?:get-childitem|gci|dir|get-content|gc|type|select-string|sls|get-location|test-path|resolve-path)(?:\s|$)/i;
const EXECUTE_WRITE_COMMAND_RE =
  /\b(?:sed\s+-i|perl\s+-pi|tee|mv|cp|rm|mkdir|rmdir|touch|truncate|chmod|chown|remove-item|del|erase|set-content|add-content|clear-content|out-file|new-item|move-item|copy-item|rename-item|set-item)\b|^git\s+(?:add|commit|rm|mv|checkout|switch|restore|reset|clean|revert|cherry-pick|merge|rebase)\b/i;
const SHELL_REDIRECT_WRITE_RE = /(^|[^\d<])>>?\s*\S|&>\s*\S/i;
const SHELL_LOOP_RE = /^(?:for|while)\s+/;
const LOOP_READ_BODY_RE =
  /(?:^|[;&|]\s*|\bdo\s+)(?:rg|grep|find|ls|cat|head|tail|wc|stat|readlink|sed\s+-n)(?:\s|$)/;
const LOOP_NON_READ_BODY_RE =
  /(?:^|[;&|]\s*|\bdo\s+)(?:node|pnpm|npm|yarn|npx|bun|tsx|cargo|python\d*|pytest|vitest|playwright|tsc|go|make|docker)(?:\s|$)/i;

function isSetupOnlySegment(segment: string): boolean {
  const trimmed = segment.trim();
  return SETUP_ONLY_SEGMENT_RE.test(trimmed) || ENV_ASSIGNMENT_ONLY_RE.test(trimmed);
}

function isReadOnlyCommandSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (SHELL_LOOP_RE.test(trimmed)) {
    return LOOP_READ_BODY_RE.test(trimmed) && !LOOP_NON_READ_BODY_RE.test(trimmed);
  }
  const stages = splitUnquoted(trimmed, ["|"]);
  if (stages.length === 0) return false;
  const first = stripCommandPreamble(stages[0]!);
  if (!POSIX_READ_PRIMARY_RE.test(first) && !POWERSHELL_READ_CMDLET_RE.test(first)) {
    return false;
  }
  return stages.slice(1).every((stage) => {
    const cleaned = stripCommandPreamble(stage);
    return (
      POSIX_PIPE_FILTER_RE.test(cleaned) ||
      POSIX_READ_PRIMARY_RE.test(cleaned) ||
      POWERSHELL_READ_CMDLET_RE.test(cleaned)
    );
  });
}

export function isShellToolCallAwaitingCommand({ kind, input }: { kind: string; input: unknown }) {
  const identity = resolveToolCallIdentity({ kind, input });
  return identity.family === "shell" && extractToolCommands(input).length === 0;
}

export function isExploreToolCall({ kind, input }: { kind: string; input: unknown }) {
  const identity = resolveToolCallIdentity({ kind, input });

  if (identity.family === "file-write") {
    return false;
  }

  if (
    identity.family === "file-read" ||
    identity.family === "search" ||
    identity.family === "explore"
  ) {
    return true;
  }

  if (identity.family !== "shell") {
    return false;
  }

  const commands = extractToolCommands(input);
  if (commands.length === 0) {
    return false;
  }

  if (commands.some((command) => EXECUTE_WRITE_COMMAND_RE.test(command))) {
    return false;
  }

  if (commands.some((command) => SHELL_REDIRECT_WRITE_RE.test(command))) {
    return false;
  }

  const meaningfulSegments = commands.filter((command) => !isSetupOnlySegment(command));
  if (meaningfulSegments.length === 0) {
    return false;
  }

  return meaningfulSegments.every((command) => isReadOnlyCommandSegment(command));
}

export function isExecuteToolCall({ kind, input }: { kind: string; input: unknown }) {
  const identity = resolveToolCallIdentity({ kind, input });
  return (
    identity.family === "shell" &&
    !isShellToolCallAwaitingCommand({ kind, input }) &&
    !isExploreToolCall({ kind, input })
  );
}
