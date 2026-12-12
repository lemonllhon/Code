import {
  EDIT_DIAGNOSTIC_MESSAGE_LIMIT,
  EDIT_DIAGNOSTIC_SAMPLE_LIMIT,
  EditDiagnosticsSchema,
  type EditDiagnostics,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { projectPathApi } from "../project-routing.js";

type Diagnostic = NonNullable<LspResult["diagnostics"]>[number];

// 路径可能包含空格，不能仅遮掉首个单词。来源、代码和正文都来自语言服务器。
function safeText(text: string): string {
  if (text.includes("/") || text.includes("\\")) return "[path redacted]";
  return text.slice(0, EDIT_DIAGNOSTIC_MESSAGE_LIMIT).replace(/[\uD800-\uDBFF]$/u, "");
}

function group(diagnostics: Diagnostic[]) {
  return {
    count: diagnostics.length,
    items: diagnostics.slice(0, EDIT_DIAGNOSTIC_SAMPLE_LIMIT).map((item) => ({
      ...item.range.start,
      severity: item.severity,
      message: safeText(item.message),
      ...(item.source && { source: safeText(item.source) }),
      ...(item.code && { code: safeText(item.code) }),
    })),
  };
}

export function compareEditDiagnostics(before: Diagnostic[], after: Diagnostic[]): EditDiagnostics {
  // 先保留同位置的问题，避免前面新增的重复项抢占原位置，再按语义抵消移行项。
  const remaining = [...before];
  const matched = new Set<number>();
  for (const samePosition of [true, false]) {
    for (const [i, item] of after.entries()) {
      if (matched.has(i)) continue;
      const index = remaining.findIndex(
        (old) =>
          old.source === item.source &&
          old.code === item.code &&
          old.severity === item.severity &&
          old.message === item.message &&
          (!samePosition ||
            (old.range.start.line === item.range.start.line &&
              old.range.start.character === item.range.start.character)),
      );
      if (index !== -1) {
        remaining.splice(index, 1);
        matched.add(i);
      }
    }
  }
  return EditDiagnosticsSchema.parse({
    status: "compared",
    added: group(after.filter((_, i) => !matched.has(i))),
    existing: group(after.filter((_, i) => matched.has(i))),
    resolved: group(remaining),
  });
}

export function editModelPath(output: Record<string, unknown>): string {
  const path = output.filePath;
  if (typeof path !== "string") return "the file";
  return output.diagnostics && projectPathApi(path).isAbsolute(path)
    ? projectPathApi(path).basename(path)
    : path;
}

export function formatEditDiagnostics(value: unknown): string {
  if (!value) return "";
  const parsed = EditDiagnosticsSchema.safeParse(value);
  if (!parsed.success) return "";
  if (parsed.data.status === "unavailable")
    return `\nNo reliable diagnostic comparison. If permitted, call LSP {"operation":"diagnostics","file_path":"<same file>"} on the same member now and before and after subsequent edits.`;
  return `\nLSP diagnostics (same file; resolved positions refer to the previous text): ${JSON.stringify(parsed.data)}`;
}
