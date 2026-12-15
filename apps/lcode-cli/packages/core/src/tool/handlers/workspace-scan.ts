import type { LspInputSchema } from "@lcode/contracts";
import type { LspQuery, LspPort } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isRelativeLspPath, lspResultSchema } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";

type Input = ReturnType<typeof LspInputSchema.parse>;
type Workspace = NonNullable<LspResult["workspace"]>;
type Baseline = NonNullable<Input["baseline"]>;

export function compareDiagnostics(previous: Baseline, current: Workspace) {
  if (JSON.stringify([...previous.files].sort()) !== JSON.stringify([...current.files].sort()))
    return;
  const key = ({ file_path, source, code, severity, message }: Baseline["items"][number]) =>
    JSON.stringify([file_path, source, code, severity, message]);
  const counts = new Map<string, number>();
  for (const item of previous.items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  let existing = 0;
  for (const item of current.items) {
    const count = counts.get(key(item)) ?? 0;
    if (count) {
      existing++;
      counts.set(key(item), count - 1);
    }
  }
  return {
    added: current.items.length - existing,
    existing,
    resolved: previous.items.length - existing,
  };
}
export async function workspaceScan(
  context: ToolExecutionContext,
  port: LspPort,
  input: Input,
  anchor: LspQuery,
): Promise<LspResult> {
  const { workspaceRoot, abortSignal: signal } = context;
  const api = projectPathApi(workspaceRoot);
  const workspace: Workspace = { scope: "files", items: [], files: [] };
  const reasons = new Set<NonNullable<LspResult["reasons"]>[number]>();
  const query = async (req: LspQuery) => {
    const result = lspResultSchema.parse(
      await port.query(req, { signal, trace: context.traceContext }),
    );
    if (result.operation !== req.operation)
      throw Object.assign(new Error(), { code: "malformed_response" });
    if (result.status === "partial") reasons.add("workspace_incomplete");
    return result;
  };
  let paths = input.files;
  let native: Workspace | undefined;
  if (!paths) {
    try {
      const result = await query({
        ...anchor,
        operation: "workspaceDiagnostics",
        position: { line: 0, character: 0 },
      });
      native = result.workspace!;
      paths = native.files;
      workspace.scope = "workspace";
    } catch (error) {
      if ((error as { code?: string }).code !== "unsupported_operation" || !input.line) throw error;
      const impact = await query({
        ...anchor,
        operation: "impact",
        position: { line: input.line - 1, character: (input.character ?? 1) - 1 },
        symbolName: input.symbol_name,
        explicitCharacter: input.character !== undefined,
      });
      paths = [
        ...new Set([
          api.relative(workspaceRoot, anchor.filePath).replaceAll("\\", "/"),
          ...(impact.locations ?? []).map((item) => item.file_path),
        ]),
      ];
      workspace.scope = "impact";
      reasons.add("workspace_incomplete");
    }
  }
  const limit = native ? 200 : 20;
  if (paths.length > limit) reasons.add("request_limit");
  for (const name of paths.slice(0, limit)) {
    signal.throwIfAborted();
    const filePath = api.resolve(workspaceRoot, name);
    const file_path = api.relative(workspaceRoot, filePath).replaceAll("\\", "/");
    if (
      !isRelativeLspPath(name) ||
      !isRelativeLspPath(file_path) ||
      !file_path ||
      file_path.length > 1024 ||
      !(await context.allowLspRead?.(filePath))
    ) {
      reasons.add("scope_filtered");
      continue;
    }
    if (workspace.files.includes(file_path)) continue;
    try {
      const rows = native
        ? native.items.filter((item) => item.file_path === file_path)
        : (await query({ ...anchor, filePath, operation: "diagnostics" })).diagnostics!;
      if (!(await context.allowLspRead?.(filePath))) {
        reasons.add("scope_filtered");
        continue;
      }
      workspace.files.push(file_path);
      workspace.items.push(...rows.map((item) => ({ ...item, file_path })));
    } catch (error) {
      signal.throwIfAborted();
      if (
        !["unsupported_operation", "timeout", "unavailable", "server_error", "busy"].includes(
          String((error as { code?: string }).code),
        )
      )
        throw error;
      reasons.add("workspace_incomplete");
    }
  }
  if (!workspace.files.length) reasons.add("workspace_incomplete");
  workspace.files.sort();
  workspace.items.sort(
    (a, b) =>
      a.file_path.localeCompare(b.file_path) ||
      a.range.start.line - b.range.start.line ||
      a.range.start.character - b.range.start.character,
  );
  const offset = input.offset ?? 0;
  const size = workspace.items.length;
  if (!reasons.size && input.baseline && !offset && size <= 100)
    workspace.comparison = compareDiagnostics(input.baseline, workspace);
  workspace.items = workspace.items.slice(offset, offset + 100);
  const omitted = Math.max(0, size - offset - workspace.items.length);
  if (omitted || offset) reasons.add("location_limit");
  signal.throwIfAborted();
  return {
    operation: "workspaceDiagnostics",
    workspace,
    status: reasons.size ? "partial" : size ? "ok" : "empty",
    omitted,
    truncated: !!omitted,
    ...(reasons.size ? { reasons: [...reasons] } : {}),
  };
}
