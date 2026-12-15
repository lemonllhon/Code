import { createHash } from "node:crypto";
import type { LspInputSchema, LspQuery, LspPort } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isRelativeLspPath, lspResultSchema } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";
import { evidenceKey } from "./lsp-evidence.js";
import { fitForModel } from "./lsp-format.js";

type Input = ReturnType<typeof LspInputSchema.parse>;
type Workspace = NonNullable<LspResult["workspace"]>;
type Baseline = NonNullable<Input["baseline"]>;

// 只保留诊断身份的摘要。开始新扫描即撤销旧基线，失败、并发迟到或裁剪均不可建立比较。
type Scan = { scope: string; items: string[] };
const scans = new Map<string, { time: number; scan?: Scan }>();

function identities(report: Baseline) {
  return report.items
    .map(({ file_path, source, code, severity, message }) =>
      createHash("sha256")
        .update(JSON.stringify([file_path, source, code, severity, message]))
        .digest("hex"),
    )
    .sort();
}

function compareDiagnostics(previous: string[], current: string[]) {
  const remaining = new Map<string, number>();
  for (const item of previous) remaining.set(item, (remaining.get(item) ?? 0) + 1);
  let existing = 0;
  for (const item of current) {
    const count = remaining.get(item) ?? 0;
    if (count) {
      remaining.set(item, count - 1);
      existing++;
    }
  }
  return { added: current.length - existing, existing, resolved: previous.length - existing };
}
export async function workspaceScan(
  context: ToolExecutionContext,
  port: LspPort,
  input: Input,
  anchor: LspQuery,
  onDispatch?: () => void,
): Promise<LspResult> {
  const { workspaceRoot, abortSignal: signal } = context;
  const api = projectPathApi(workspaceRoot);
  // 同一入口的分组复查会交错进行，按请求文件集合隔离票据，避免后一组撤销前一组基线。
  const group = input.files ? [...new Set(input.files)].sort() : null;
  const key = createHash("sha256")
    .update(JSON.stringify([evidenceKey(context, anchor.filePath), group]))
    .digest("hex");
  const prior = scans.get(key);
  const ticket: { time: number; scan?: Scan } = { time: performance.now() };
  scans.delete(key);
  if (scans.size >= 64) scans.delete(scans.keys().next().value!);
  scans.set(key, ticket);
  const services = new Map<string, string>();
  const workspace: Workspace = { scope: "files", items: [], files: [] };
  const reasons = new Set<NonNullable<LspResult["reasons"]>[number]>();
  const query = async (req: LspQuery) => {
    signal.throwIfAborted();
    onDispatch?.();
    const result = lspResultSchema.parse(
      await port.query(req, {
        signal,
        trace: context.traceContext,
        onMeta: ({ serverId }) => services.set(req.filePath, serverId),
      }),
    );
    signal.throwIfAborted();
    if (result.operation !== req.operation)
      throw Object.assign(new Error(), { code: "malformed_response" });
    if (result.status === "partial") {
      reasons.add("workspace_incomplete");
      for (const reason of result.reasons ?? []) reasons.add(reason);
    }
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
      if (
        native.scope !== "workspace" ||
        new Set(paths).size !== paths.length ||
        native.items.some((item) => !native!.files.includes(item.file_path))
      )
        reasons.add("workspace_incomplete");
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
  workspace.items = workspace.items.slice(offset, offset + 100);
  const omitted = Math.max(0, size - offset - workspace.items.length);
  if (omitted || offset) reasons.add("location_limit");
  signal.throwIfAborted();
  const result: LspResult = {
    operation: "workspaceDiagnostics",
    workspace,
    status: reasons.size ? "partial" : size ? "ok" : "empty",
    omitted,
    truncated: !!omitted,
    ...(reasons.size ? { reasons: [...reasons] } : {}),
  };
  if (reasons.size || !context.sessionId || scans.get(key) !== ticket) return result;
  const servers = native
    ? [services.get(anchor.filePath)]
    : workspace.files.map((name) => services.get(api.resolve(workspaceRoot, name)));
  if (!servers.every(Boolean)) return result;
  const scope = createHash("sha256")
    .update(JSON.stringify([workspace.scope, workspace.files, servers]))
    .digest("hex");
  const items = identities(workspace);
  const previous = prior?.scan;
  const legacy = input.baseline;
  if (
    previous &&
    previous.scope === scope &&
    performance.now() - prior.time < 600_000 &&
    (!legacy ||
      (JSON.stringify([...legacy.files].sort()) === JSON.stringify(workspace.files) &&
        JSON.stringify(identities(legacy)) === JSON.stringify(previous.items)))
  ) {
    workspace.comparison = compareDiagnostics(previous.items, items);
  }
  if (fitForModel(result, input.compact).status !== "partial") ticket.scan = { scope, items };
  else delete workspace.comparison;
  return result;
}
