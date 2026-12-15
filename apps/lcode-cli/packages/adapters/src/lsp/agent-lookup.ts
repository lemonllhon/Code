import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, malformed, LspError } from "./documents.js";

function clean(value: string) {
  return redactLspDiagnosticText(value.slice(0, 512)).text;
}
function doc(value: unknown) {
  const text = isRecord(value) ? value.value : value;
  return typeof text === "string" ? clean(text) : undefined;
}
function signatures(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.signatures)) return malformed();
  const active = typeof value.activeSignature === "number" ? value.activeSignature : undefined;
  const labels: string[] = [];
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
    labels.push(
      [
        i === active ? "*" : "",
        clean(entry.label),
        name ? "parameter " + String(selected) + ": " + clean(name) : undefined,
        doc(isRecord(param) ? param.documentation : undefined),
        doc(entry.documentation),
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return { labels, omitted: value.signatures.length - labels.length, incomplete: false };
}
const kinds = new Map([
  [2, "method"],
  [3, "function"],
  [5, "field"],
  [10, "property"],
  [20, "enum member"],
  [21, "constant"],
]);
function members(value: unknown, prefix: string) {
  const items: unknown = isRecord(value) ? value.items : value;
  if (!Array.isArray(items)) return malformed();
  const labels = new Set<string>();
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
    if (kind) labels.add([kind, clean(label), doc(entry.detail)].filter(Boolean).join(" "));
  }
  return {
    labels: [...labels].slice(0, 20),
    omitted: Math.max(0, labels.size - 20),
    incomplete: isRecord(value) && value.isIncomplete === true,
    clipped: items.length > 2048,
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
  const lookup =
    result === null
      ? { labels: [], omitted: 0, incomplete: false }
      : method === "completion"
        ? members(result, request.query ?? "")
        : signatures(result);
  const { labels, omitted, incomplete } = lookup;
  const joined = labels.join("\n");
  // isIncomplete 表示服务还可能返回更多候选，不能据此声称本地丢弃了内容。
  const truncated =
    !!omitted || ("clipped" in lookup && lookup.clipped === true) || joined.length > 10000;
  return {
    operation,
    status: truncated || incomplete ? "partial" : joined ? "ok" : "empty",
    hover: joined ? { text: joined.slice(0, 10000) } : null,
    omitted,
    truncated,
    ...(truncated ? { reasons: ["output_limit"] } : {}),
  };
}
