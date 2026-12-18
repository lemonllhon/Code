import type { Logger, ModelToolCall, ModelToolInputError } from "@lcode/contracts";

interface NormalizeModelToolInputOptions {
  logger?: Logger;
  source: "generateText" | "streamText";
  toolName?: string;
}

const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u;
const HEX4_RE = /^[0-9a-fA-F]{4}$/u;
const STRUCTURAL_CHARS = ",}][{";

function isJsonWhitespace(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/**
 * 保守单遍 JSON 语法修复（仅在原生 JSON.parse 失败后触发）：
 * - 补全对象裸键引号（如 `{pattern: "a"}`）；
 * - 补全未加引号的简单字符串值引号（保留 true/false/null/合法数字，不猜含逗号或截断结构）；
 * - 移除 `}` / `]` 前的尾逗号；
 * - 转义字符串内未转义的控制字符与非法反斜杠（如 Windows 路径 `D:\Work` → `D:\\Work`）。
 * 修复产物必须重新经 JSON.parse 验证为非 null 普通对象，否则原样按 invalid_json 拒绝。
 */
export function repairToolInputJson(raw: string): Record<string, unknown> | undefined {
  let out = "";
  let i = 0;
  const n = raw.length;
  let inStr = false;
  const stack: string[] = [];

  while (i < n) {
    const c = raw[i]!;
    if (inStr) {
      if (c === "\\") {
        const next = raw[i + 1];
        const valid =
          next !== undefined &&
          (next === '"' ||
            next === "\\" ||
            next === "/" ||
            next === "b" ||
            next === "f" ||
            next === "n" ||
            next === "r" ||
            next === "t" ||
            (next === "u" && HEX4_RE.test(raw.slice(i + 2, i + 6))));
        out += valid ? "\\" + next : "\\\\";
        i += valid ? 2 : 1;
        continue;
      }
      if (c === '"') {
        inStr = false;
        out += c;
        i++;
        continue;
      }
      const code = c.charCodeAt(0);
      if (code < 0x20) {
        out += "\\u" + code.toString(16).padStart(4, "0");
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }

    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === "{" || c === "[") {
      stack.push(c);
      out += c;
      i++;
      continue;
    }
    if (c === "}" || c === "]") {
      stack.pop();
      out += c;
      i++;
      continue;
    }
    if (c === ":" || isJsonWhitespace(c)) {
      out += c;
      i++;
      continue;
    }
    if (c === ",") {
      let k = i + 1;
      while (k < n && isJsonWhitespace(raw[k])) k++;
      if (k < n && (raw[k] === "}" || raw[k] === "]")) {
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }

    let p = out.length;
    while (p > 0 && isJsonWhitespace(out[p - 1])) p--;
    const prev = p > 0 ? out[p - 1] : "";
    const top = stack.length > 0 ? stack[stack.length - 1] : "";
    const keySlot = top === "{" && (prev === "{" || prev === ",");
    const valueSlot = prev === ":" || prev === "[" || (prev === "," && top === "[");
    if (keySlot || valueSlot) {
      let j = i;
      while (
        j < n &&
        !STRUCTURAL_CHARS.includes(raw[j]!) &&
        !(keySlot && (isJsonWhitespace(raw[j]) || raw[j] === ":"))
      ) {
        j++;
      }
      if (keySlot) {
        let k = j;
        while (k < n && isJsonWhitespace(raw[k])) k++;
        if (k < n && raw[k] === ":") {
          out += JSON.stringify(raw.slice(i, j));
          i = j;
          continue;
        }
      }
      let end = j;
      while (end > i && isJsonWhitespace(raw[end - 1])) end--;
      const run = raw.slice(i, end);
      if (run) {
        const isLiteral =
          run === "true" || run === "false" || run === "null" || JSON_NUMBER_RE.test(run);
        out += isLiteral ? run : JSON.stringify(run);
        out += raw.slice(end, j);
        i = j;
        continue;
      }
    }
    out += c;
    i++;
  }

  if (inStr || stack.length > 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(out);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function normalizeModelToolInput(
  input: unknown,
  options: NormalizeModelToolInputOptions,
): Pick<ModelToolCall, "input" | "inputError"> {
  if (input === undefined) {
    return { input: {} };
  }
  if (input === null) {
    // 上游会先把合法 JSON 字面量 "null" 解析成原生 null；
    // 这里必须与 string parse-null 使用相同恢复语义，且不能伪造原始长度。
    return rejectMalformedToolInput(
      new TypeError("Model tool input must not be null"),
      options,
      { code: "null_input" },
      { inputType: "null" },
    );
  }
  if (typeof input !== "string") {
    return { input };
  }
  if (input.length === 0) {
    return { input: {} };
  }

  const stripped = stripByteOrderMark(input);
  try {
    const normalizedInput = JSON.parse(stripped);
    if (normalizedInput === null) {
      return rejectMalformedToolInput(
        new TypeError("Model tool input must not be null"),
        options,
        { code: "null_input", inputLength: input.length },
        { inputLength: input.length },
      );
    }
    return { input: normalizedInput };
  } catch (error) {
    const repaired = repairToolInputJson(stripped);
    if (repaired !== undefined) {
      options.logger?.debug("Model tool input JSON conservatively repaired", {
        event: "model.tool_input.repaired",
        inputLength: input.length,
        module: "adapters.model.tool-input-normalization",
        source: options.source,
        toolName: options.toolName,
      });
      return { input: repaired };
    }
    // 根因：非法或截断的 JSON 被擦成 {}，既误报必填字段缺失，又可能执行无参数工具。
    // 保留安全解析结果，由原 executor 闭合一次失败；不能把整个请求重放而重复 sibling 副作用。
    return rejectMalformedToolInput(
      error,
      options,
      { code: "invalid_json", inputLength: input.length },
      { inputLength: input.length },
    );
  }
}

function rejectMalformedToolInput(
  error: unknown,
  options: NormalizeModelToolInputOptions,
  inputError: ModelToolInputError,
  inputContext: { inputLength: number } | { inputType: "null" },
): Pick<ModelToolCall, "input" | "inputError"> {
  options.logger?.warn("Model tool input JSON normalization failed", {
    event: "model.tool_input.normalize_failed",
    ...inputContext,
    module: "adapters.model.tool-input-normalization",
    parseErrorType: parseErrorType(error),
    recovery: "tool_error",
    source: options.source,
    status: "failed",
    toolName: options.toolName,
  });
  return { input: {}, inputError };
}

function stripByteOrderMark(input: string): string {
  return input.startsWith("\uFEFF") ? input.slice(1) : input;
}

function parseErrorType(error: unknown): string {
  return error instanceof Error && error.name ? error.name : typeof error;
}
