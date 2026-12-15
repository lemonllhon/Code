import {
  lspToolResultSchema,
  type LspOperation,
  type LspResult,
  type LspToolResult,
} from "@lcode/shared";

export const LSP_MODEL_BYTES = 20 * 1024;
export const LSP_RESULT_BYTES = 64 * 1024;

const compactRows = 12;
const compactChars = 1024;

export function buildDegradedPrimaryResult(operation: LspOperation): LspResult | undefined {
  if (operation === "diagnostics") return undefined;
  if (operation === "hover") {
    return {
      operation: "hover",
      status: "partial",
      hover: null,
      truncated: false,
      omitted: 0,
      reasons: ["unsupported"],
    };
  }
  return {
    operation,
    status: "partial",
    locations: [],
    truncated: false,
    omitted: 0,
    reasons: ["unsupported"],
  };
}

export function fitOne(
  result: LspResult,
  bytes: number,
  chars: number,
  compact: boolean,
): LspResult {
  const fits = (item: LspResult) => {
    const text = JSON.stringify(item);
    return text.length <= chars && Buffer.byteLength(text) <= bytes;
  };
  if (result.preview) {
    if (fits(result)) return result;
    return {
      ...result,
      status: "partial",
      preview: { text: "Preview exceeds output limit", files: [] },
      truncated: true,
      reasons: ["output_limit"],
    };
  }
  if (result.workspace) {
    const workspace = {
      ...result.workspace,
      items: [...result.workspace.items],
      files: [...result.workspace.files],
    };
    const fitted = { ...result, workspace };
    while (!fits(fitted) || (compact && workspace.items.length > compactRows)) {
      fitted.status = "partial";
      fitted.truncated = true;
      fitted.reasons = ["output_limit"];
      delete workspace.comparison;
      if (workspace.items.pop()) fitted.omitted++;
      else if (!workspace.files.pop()) break;
    }
    return fitted;
  }
  const count = result.diagnostics?.length ?? result.locations?.length ?? 0;
  if (
    (!compact || (count <= compactRows && (result.hover?.text.length ?? 0) <= compactChars)) &&
    fits(result)
  )
    return result;
  const text = result.hover ? Array.from(result.hover.text) : [];
  const reasons = new Set(result.reasons);
  reasons.add("output_limit");
  const render = (length: number): LspResult => ({
    ...result,
    status: "partial",
    truncated: true,
    reasons: [...reasons],
    omitted: result.omitted + (result.hover ? 0 : count - length),
    ...(result.hover
      ? { hover: { ...result.hover, text: text.slice(0, length).join("") } }
      : result.diagnostics
        ? { diagnostics: result.diagnostics.slice(0, length) }
        : { locations: result.locations?.slice(0, length) }),
  });
  let lo = 0,
    hi = result.hover ? text.length : count;
  if (compact) hi = Math.min(hi, result.hover ? compactChars : compactRows);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(render(mid))) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

export function fitResults(
  { additionalResults, ...first }: LspToolResult,
  bytes: number,
  chars: number,
  compact = false,
): LspToolResult {
  if (!additionalResults) return fitOne(first, bytes, chars, compact);
  // 为每项保留独立预算，避免首个长悬停挤掉后续结果及其错误。
  const count = additionalResults.length + 1;
  const envelope = 64;
  const fit = (item: LspResult) =>
    fitOne(item, (bytes - envelope) / count, (chars - envelope) / count, compact);
  return {
    ...fit(first),
    additionalResults: additionalResults.map((item) => ("error" in item ? item : fit(item))),
  };
}

export function formatLspResult(output: unknown): string {
  const parsed = lspToolResultSchema.safeParse(output);
  if (!parsed.success) return typeof output === "string" ? output : "Invalid LSP result";
  const value = parsed.data;
  const items = [value, ...(value.additionalResults ?? [])];
  const rustIncomplete = items.some(
    (item) => !("error" in item) && item.reasons?.includes("rust_workspace_incomplete"),
  );
  const workspaceIncomplete = items.some(
    (item) => !("error" in item) && item.reasons?.includes("workspace_incomplete"),
  );
  const hasTruncated = items.some(
    (item) => !("error" in item) && item.truncated && item.omitted > 0,
  );
  const parts: string[] = [];
  if (rustIncomplete) {
    parts.push(
      "Rust workspace analysis is incomplete. Use Grep and Read on the same project member to verify candidates before editing. Missing hits do not prove absence. Cargo dependency downloads are managed in settings. Do not fetch dependencies or ask for download approval in chat in response to this warning.",
    );
  } else if (workspaceIncomplete) {
    parts.push(
      "Workspace analysis or external dependencies for this language server are incomplete. Positive hits are usable, but empty or partial results do not prove absence, and unresolved import/type diagnostics may come from uncached external dependencies (such as Maven or NuGet packages) rather than project code defects. Project dependency downloads are managed in settings—do not fetch dependencies or ask for download approval in chat. Use Grep and Read on the same project member to verify callers, implementations, and references before deleting or changing signatures.",
    );
  }
  if (hasTruncated && !value.preview && !value.hover) {
    parts.push(
      "Pass offset (0-based) to paginate remaining truncated symbols, locations, or diagnostics.",
    );
  }
  if (parts.length === 0) return JSON.stringify(fitResults(value, LSP_MODEL_BYTES, 16000));
  const guidance = parts.join(" ");
  const reserve = JSON.stringify({ guidance }).length;
  return JSON.stringify({
    ...fitResults(value, LSP_MODEL_BYTES - reserve, 16000 - reserve),
    guidance,
  });
}
