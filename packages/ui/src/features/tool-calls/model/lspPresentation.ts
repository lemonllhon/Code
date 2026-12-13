import {
  isRelativeLspPath,
  lspOperationSchema,
  lspToolResultSchema,
  type LspToolResult,
} from "@lcode/shared";

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function getLspSourceTarget(input: unknown, fullPath = false): string | undefined {
  if (
    !input ||
    typeof input !== "object" ||
    !("file_path" in input) ||
    typeof input.file_path !== "string"
  )
    return;
  const path = input.file_path.trim();
  const fileName = path.split(/[/\\]/u).at(-1);
  if (!fileName) return;
  const target = fullPath && isRelativeLspPath(path) ? path : fileName;
  const label =
    fullPath || target.length <= 48 ? target : `${Array.from(target).slice(0, 47).join("")}…`;
  if ("query" in input && typeof input.query === "string" && input.query.trim()) {
    return `${label} · ${input.query.trim()}`;
  }
  const hasLine = "line" in input && isPositiveInteger(input.line);
  const hasChar = "character" in input && isPositiveInteger(input.character);
  if (hasLine && hasChar) return `${label}:${input.line}:${input.character}`;
  if (
    hasLine &&
    "symbol_name" in input &&
    typeof input.symbol_name === "string" &&
    input.symbol_name.trim()
  )
    return `${label}:${input.line} · ${input.symbol_name.trim()}`;
  return label;
}

function readOperation(input: unknown) {
  if (!input || typeof input !== "object" || !("operation" in input)) return;
  return lspOperationSchema.safeParse(input.operation).data;
}

export function getLspOperationLabel(
  intl: { formatMessage: (descriptor: { id: string }) => string },
  input: unknown,
): string {
  const operation = readOperation(input);
  return intl.formatMessage({ id: `chat.toolCall.lsp.${operation ?? "query"}` });
}

export function readLspResult(input: unknown, output: unknown): LspToolResult | undefined {
  if (typeof output !== "string" || output.length > 65536) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return;
  }
  const result = lspToolResultSchema.safeParse(parsed).data;
  if (!result || result.operation !== readOperation(input)) return;
  if (result.additionalResults) {
    const queries =
      input && typeof input === "object" && "additional_queries" in input
        ? input.additional_queries
        : undefined;
    if (
      !Array.isArray(queries) ||
      queries.length !== result.additionalResults.length ||
      result.additionalResults.some((item, i) => item.operation !== readOperation(queries[i]))
    )
      return;
  }
  return result;
}
