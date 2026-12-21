import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { Report } from "./diagnostics.js";
import { LspError, isRecord, malformed, readSource } from "./documents.js";

const MAX_WORKSPACE_DIAGNOSTICS = 100;
const MAX_NATIVE_FILES = 200;
const MAX_WORKSPACE_BYTES = 60_000;
type Reason = NonNullable<LspResult["reasons"]>[number];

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
  let bytes = Buffer.byteLength(JSON.stringify(workspace));
  let bytesExhausted = false;
  let truncated = value.items.length > MAX_NATIVE_FILES;
  let omitted = 0;
  const reasons = new Set<Reason>();
  if (truncated) reasons.add("location_limit");
  const budget = { remainingBytes: 8 * 1024 * 1024 };
  for (const doc of value.items.slice(0, MAX_NATIVE_FILES)) {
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
    // 单文档首页的 50 条上限会丢掉工作区第 51 条以后的诊断，分页之前按工作区剩余容量收集。
    const report = new Report();
    report.add(doc.items);
    const page = report.collect(MAX_WORKSPACE_DIAGNOSTICS - workspace.items.length);
    for (const reason of page.reasons ?? []) reasons.add(reason);
    omitted += page.omitted;
    truncated ||= page.truncated;
    // 路径也占用输出预算。保留能放下的最长前缀，不能因最后一条过大丢掉整个文件。
    bytes += Buffer.byteLength(JSON.stringify(file_path)) + Number(workspace.files.length > 0);
    if (bytes > MAX_WORKSPACE_BYTES) {
      truncated = true;
      reasons.add("output_limit");
      omitted += page.diagnostics.length;
      continue;
    }
    workspace.files.push(file_path);
    for (const diagnostic of page.diagnostics) {
      const row = { ...diagnostic, file_path };
      const size = Buffer.byteLength(JSON.stringify(row)) + Number(workspace.items.length > 0);
      if (bytesExhausted || bytes + size > MAX_WORKSPACE_BYTES) {
        bytesExhausted = true;
        truncated = true;
        reasons.add("output_limit");
        omitted++;
        continue;
      }
      bytes += size;
      workspace.items.push(row);
    }
  }
  partial ||= truncated || omitted > 0 || reasons.size > 0 || !workspace.files.length;
  if (partial) reasons.add("workspace_incomplete");
  return {
    operation: "workspaceDiagnostics",
    workspace,
    status: partial ? "partial" : workspace.items.length ? "ok" : "empty",
    truncated,
    omitted,
    ...(reasons.size ? { reasons: [...reasons] } : {}),
  };
}
