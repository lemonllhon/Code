import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, malformed, LspError } from "./documents.js";

const MAX_SIGNATURE_LABEL = 4096;
const MAX_LOOKUP_TEXT = 512;
const MAX_JOINED_TEXT = 10_000;

// 根因：原先 clean() 无条件按 512 字符截断签名标签且未向上传递裁剪状态，导致多参数函数丢失尾部参数与返回类型却仍报告 status: "ok"、truncated: false。
// 修复依据：将函数签名主体上限提升至 4096 字符以完整保留常规长签名，并精确追踪任意字段裁剪与脱敏状态以同步降级为 partial + truncated。
function sanitizeField(value: string, limit = MAX_LOOKUP_TEXT) {
  let slice = value;
  let clipped = false;
  if (slice.length > limit) {
    clipped = true;
    slice = slice.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
  }
  const { text, redacted } = redactLspDiagnosticText(slice);
  return { text, clipped, redacted };
}

function sanitizeDoc(value: unknown, limit = MAX_LOOKUP_TEXT) {
  const text = isRecord(value) ? value.value : value;
  return typeof text === "string" ? sanitizeField(text, limit) : undefined;
}

interface LookupCollection {
  labels: string[];
  omitted: number;
  incomplete: boolean;
  clipped: boolean;
  redacted: boolean;
}

function signatures(value: unknown): LookupCollection {
  if (!isRecord(value) || !Array.isArray(value.signatures)) return malformed();
  const active = typeof value.activeSignature === "number" ? value.activeSignature : undefined;
  const labels: string[] = [];
  let clipped = false;
  let redacted = false;
  const take = (field: { text: string; clipped: boolean; redacted: boolean } | undefined) => {
    if (!field) return undefined;
    clipped ||= field.clipped;
    redacted ||= field.redacted;
    return field.text;
  };
  const indexes = new Set([
    ...(active !== undefined && value.signatures[active] ? [active] : []),
    0,
    1,
    2,
  ]);
  for (const i of indexes) {
    if (i >= value.signatures.length || labels.length === 3) break;
    const entry: unknown = value.signatures[i];
    if (!isRecord(entry) || typeof entry.label !== "string") return malformed();
    const selected = entry.activeParameter ?? value.activeParameter;
    const param: unknown =
      Array.isArray(entry.parameters) && typeof selected === "number"
        ? entry.parameters[selected]
        : undefined;
    const label = isRecord(param) ? param.label : undefined;
    const name =
      typeof label === "string"
        ? label
        : Array.isArray(label) && label.length === 2 && label.every(Number.isSafeInteger)
          ? entry.label.slice(label[0], label[1])
          : undefined;
    const paramText = name ? take(sanitizeField(name, MAX_LOOKUP_TEXT)) : undefined;
    labels.push(
      [
        i === active ? "*" : "",
        take(sanitizeField(entry.label, MAX_SIGNATURE_LABEL)),
        paramText ? "parameter " + String(selected) + ": " + paramText : undefined,
        take(sanitizeDoc(isRecord(param) ? param.documentation : undefined)),
        take(sanitizeDoc(entry.documentation)),
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return {
    labels,
    omitted: value.signatures.length - labels.length,
    incomplete: false,
    clipped,
    redacted,
  };
}

const kinds = new Map([
  [2, "method"],
  [3, "function"],
  [5, "field"],
  [10, "property"],
  [20, "enum member"],
  [21, "constant"],
]);

function members(value: unknown, prefix: string): LookupCollection {
  const items: unknown = isRecord(value) ? value.items : value;
  if (!Array.isArray(items)) return malformed();
  const entries = new Map<string, { clipped: boolean; redacted: boolean }>();
  for (const entry of items.slice(0, 2048)) {
    if (!isRecord(entry) || typeof entry.label !== "string") return malformed();
    // clangd 的显示标签带前导空格，TS 的过滤键可能带访问符。两者都要保留按成员名检索的能力。
    const label = entry.label.trimStart();
    if (!label || entry.insertTextFormat === 2) continue;
    if (
      !label.startsWith(prefix) &&
      !(typeof entry.filterText === "string" && entry.filterText.startsWith(prefix))
    )
      continue;
    const kind = typeof entry.kind === "number" ? kinds.get(entry.kind) : "candidate";
    if (kind) {
      const cleanLabel = sanitizeField(label);
      const cleanDetail = sanitizeDoc(entry.detail);
      const line = [kind, cleanLabel.text, cleanDetail?.text].filter(Boolean).join(" ");
      const prev = entries.get(line);
      entries.set(line, {
        clipped: Boolean(prev?.clipped || cleanLabel.clipped || cleanDetail?.clipped),
        redacted: Boolean(prev?.redacted || cleanLabel.redacted || cleanDetail?.redacted),
      });
    }
  }
  const selected = [...entries.entries()].slice(0, 20);
  return {
    labels: selected.map(([line]) => line),
    omitted: Math.max(0, entries.size - 20),
    incomplete: isRecord(value) && value.isIncomplete === true,
    clipped: items.length > 2048 || selected.some(([, meta]) => meta.clipped),
    redacted: selected.some(([, meta]) => meta.redacted),
  };
}

export async function queryAgentLookup(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  request: LspQuery,
  uri: string,
  signal: AbortSignal,
): Promise<LspResult> {
  const { operation, position } = request;
  const method = operation === "signatureHelp" ? "signatureHelp" : "completion";
  if (!caps[method + "Provider"])
    throw new LspError("unsupported_operation", "Lookup unavailable.");
  const result = await connection.request(
    "textDocument/" + method,
    { textDocument: { uri }, position },
    signal,
  );
  const lookup: LookupCollection =
    result === null
      ? { labels: [], omitted: 0, incomplete: false, clipped: false, redacted: false }
      : method === "completion"
        ? members(result, request.query ?? "")
        : signatures(result);
  const { labels, omitted, incomplete, clipped, redacted } = lookup;
  const joined = labels.join("\n");
  // isIncomplete 表示服务还可能返回更多候选，不能据此声称本地丢弃了内容。
  const truncated = !!omitted || clipped || joined.length > MAX_JOINED_TEXT;
  const reasons: NonNullable<LspResult["reasons"]> = [];
  if (truncated) reasons.push("output_limit");
  if (redacted) reasons.push("scope_filtered");
  const rendered =
    joined.length > MAX_JOINED_TEXT
      ? joined.slice(0, MAX_JOINED_TEXT).replace(/[\uD800-\uDBFF]$/u, "")
      : joined;
  return {
    operation,
    status: truncated || incomplete || redacted ? "partial" : rendered ? "ok" : "empty",
    hover: rendered ? { text: rendered } : null,
    omitted,
    truncated,
    ...(reasons.length ? { reasons } : {}),
  };
}
