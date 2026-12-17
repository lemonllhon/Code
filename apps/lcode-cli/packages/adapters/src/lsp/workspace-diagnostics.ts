import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { Report } from "./diagnostics.js";
import { LspError, isRecord, malformed, readSource } from "./documents.js";

export async function queryWorkspaceDiagnostics(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  root: string,
  signal: AbortSignal,
): Promise<LspResult> {
  const provider = caps.diagnosticProvider;
  if (!isRecord(provider) || provider.workspaceDiagnostics !== true)
    throw new LspError("unsupported_operation", "Specify files for a bounded scan.");
  const value = await connection.request(
    "workspace/diagnostic",
    { identifier: provider.identifier, previousResultIds: [] },
    signal,
  );
  if (!isRecord(value) || !Array.isArray(value.items)) return malformed();
  const workspace: NonNullable<LspResult["workspace"]> = {
    scope: "workspace",
    files: [],
    items: [],
  };
  let partial = false;
  let truncated = value.items.length > 200;
  const budget = { remainingBytes: 8 * 1024 * 1024 };
  for (const doc of value.items.slice(0, 200)) {
    signal.throwIfAborted();
    if (!isRecord(doc) || typeof doc.uri !== "string") return malformed();
    if (doc.kind !== "full" || !doc.uri.startsWith("file:")) {
      partial = true;
      continue;
    }
    let file_path: string;
    try {
      const filePath = fileURLToPath(doc.uri);
      const source = await readSource(
        { workspaceRoot: root, filePath, position: { line: 0, character: 0 } },
        signal,
        root,
        budget,
      );
      file_path = relative(source.root, fileURLToPath(source.uri)).replaceAll("\\", "/");
    } catch {
      signal.throwIfAborted();
      partial = true;
      continue;
    }
    if (file_path.length > 1024 || workspace.files.includes(file_path)) {
      partial = true;
      continue;
    }
    const report = new Report();
    report.add(doc.items);
    const result = report.finish(1);
    partial ||= result.status === "partial";
    workspace.files.push(file_path);
    workspace.items.push(...(result.diagnostics ?? []).map((item) => ({ ...item, file_path })));
    if (workspace.items.length > 100 || Buffer.byteLength(JSON.stringify(workspace)) > 60000) {
      workspace.files.pop();
      workspace.items = workspace.items.filter((item) => item.file_path !== file_path);
      truncated = true;
      break;
    }
  }
  partial ||= truncated || !workspace.files.length;
  return {
    operation: "workspaceDiagnostics",
    workspace,
    status: partial ? "partial" : workspace.items.length ? "ok" : "empty",
    truncated,
    omitted: 0,
    ...(partial ? { reasons: ["workspace_incomplete"] } : {}),
  };
}
