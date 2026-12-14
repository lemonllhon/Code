import type { AgentDiagnostic } from "@lcode/shared";
import { isValidSubagentName } from "@lcode/shared/specialist-role-presets";

const BUILT_IN_AGENT_NAMES = new Set(["general-purpose", "Explore"]);

export interface ParsedCodexAgentToml {
  name: string;
  description: string;
  developerInstructions: string;
  filePath: string;
}

/**
 * 轻量解析 Codex `agents/*.toml` 顶层字符串键（name / description / developer_instructions）。
 * 仅读取角色定义所需的三个字段，不触碰 config.toml 或任何凭据配置。
 */
export function parseCodexAgentToml(
  content: string,
  filePath: string,
): { agent?: ParsedCodexAgentToml; diagnostic?: AgentDiagnostic } {
  const fields = parseTopLevelTomlStrings(content);
  const name = fields.get("name")?.trim() ?? "";
  const description = fields.get("description")?.trim() ?? "";
  const developerInstructions = fields.get("developer_instructions")?.trim() ?? "";

  if (!name) {
    return {
      diagnostic: {
        code: "codex_agent_missing_name",
        message: `Codex agent TOML is missing "name": ${filePath}`,
        path: filePath,
      },
    };
  }
  if (!isValidSubagentName(name)) {
    return {
      diagnostic: {
        code: "codex_agent_invalid_name",
        message: `Codex agent name "${name}" contains unsupported characters: ${filePath}`,
        path: filePath,
      },
    };
  }
  if (BUILT_IN_AGENT_NAMES.has(name)) {
    return {
      diagnostic: {
        code: "codex_agent_reserved_name",
        message: `Codex agent name "${name}" conflicts with built-in agent: ${filePath}`,
        path: filePath,
      },
    };
  }
  if (!description || !developerInstructions) {
    return {
      diagnostic: {
        code: "codex_agent_incomplete",
        message: `Codex agent "${name}" must provide both description and developer_instructions`,
        path: filePath,
      },
    };
  }
  return {
    agent: {
      name,
      description,
      developerInstructions,
      filePath,
    },
  };
}

function parseTopLevelTomlStrings(raw: string): Map<string, string> {
  const input = raw.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  const fields = new Map<string, string>();
  let index = 0;

  while (index < input.length) {
    index = skipWhitespaceAndComments(input, index);
    if (index >= input.length || input[index] === "[") break;

    const keyMatch = /^([A-Za-z0-9_-]+)[ \t]*=[ \t]*/u.exec(input.slice(index));
    if (!keyMatch) {
      index = skipToNextLine(input, index);
      continue;
    }
    const key = keyMatch[1]!;
    index += keyMatch[0].length;
    const parsed = parseTomlStringValue(input, index);
    if (parsed) {
      fields.set(key, parsed.value);
      index = skipToNextLine(input, parsed.nextIndex);
    } else {
      index = skipToNextLine(input, index);
    }
  }
  return fields;
}

function skipWhitespaceAndComments(input: string, start: number): number {
  let index = start;
  while (index < input.length) {
    const ch = input[index];
    if (ch === " " || ch === "\t" || ch === "\n") {
      index += 1;
      continue;
    }
    if (ch === "#") {
      index = skipToNextLine(input, index);
      continue;
    }
    break;
  }
  return index;
}

function skipToNextLine(input: string, start: number): number {
  const nextNewline = input.indexOf("\n", start);
  return nextNewline < 0 ? input.length : nextNewline + 1;
}

function parseTomlStringValue(
  input: string,
  start: number,
): { value: string; nextIndex: number } | null {
  if (input.startsWith('"""', start)) {
    let cursor = start + 3;
    if (input[cursor] === "\n") cursor += 1;
    let out = "";
    while (cursor < input.length) {
      if (input.startsWith('"""', cursor)) return { value: out, nextIndex: cursor + 3 };
      if (input[cursor] === "\\") {
        const escaped = decodeTomlEscape(input, cursor + 1, true);
        if (escaped) {
          out += escaped.text;
          cursor = escaped.nextIndex;
          continue;
        }
      }
      out += input[cursor];
      cursor += 1;
    }
    return null;
  }
  if (input.startsWith("'''", start)) {
    let cursor = start + 3;
    if (input[cursor] === "\n") cursor += 1;
    const end = input.indexOf("'''", cursor);
    return end < 0 ? null : { value: input.slice(cursor, end), nextIndex: end + 3 };
  }
  if (input[start] === '"') {
    let cursor = start + 1;
    let out = "";
    while (cursor < input.length && input[cursor] !== "\n") {
      if (input[cursor] === '"') return { value: out, nextIndex: cursor + 1 };
      if (input[cursor] === "\\") {
        const escaped = decodeTomlEscape(input, cursor + 1, false);
        if (escaped) {
          out += escaped.text;
          cursor = escaped.nextIndex;
          continue;
        }
      }
      out += input[cursor];
      cursor += 1;
    }
    return null;
  }
  if (input[start] === "'") {
    const end = input.indexOf("'", start + 1);
    const newline = input.indexOf("\n", start + 1);
    if (end < 0 || (newline >= 0 && newline < end)) return null;
    return { value: input.slice(start + 1, end), nextIndex: end + 1 };
  }
  return null;
}

function decodeTomlEscape(
  input: string,
  index: number,
  multiline: boolean,
): { text: string; nextIndex: number } | null {
  if (index >= input.length) return null;
  const ch = input[index];
  if (ch === "n") return { text: "\n", nextIndex: index + 1 };
  if (ch === "r") return { text: "\r", nextIndex: index + 1 };
  if (ch === "t") return { text: "\t", nextIndex: index + 1 };
  if (ch === '"') return { text: '"', nextIndex: index + 1 };
  if (ch === "\\") return { text: "\\", nextIndex: index + 1 };
  if (multiline && (ch === "\n" || ch === " " || ch === "\t")) {
    let cursor = index;
    while (cursor < input.length && (input[cursor] === " " || input[cursor] === "\t")) cursor += 1;
    if (input[cursor] === "\n") {
      cursor += 1;
      while (
        cursor < input.length &&
        (input[cursor] === " " || input[cursor] === "\t" || input[cursor] === "\n")
      ) {
        cursor += 1;
      }
      return { text: "", nextIndex: cursor };
    }
  }
  return null;
}
