import { createHash } from "node:crypto";
import type { LspDeliveryLease, LspInputSchema, LspPort, LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isRelativeLspPath, lspResultSchema } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";
import { evidenceKey } from "./lsp-evidence.js";
import { fitForModel } from "./lsp-format.js";
import {
  canonicalizeNativeWorkspaceReport,
  compareDiagnosticRows,
  compareStringsStrict,
  type CanonicalNativeReport,
} from "./workspace-scan-diagnostics.js";
import {
  scanDiagnosticPages,
  SCAN_QUERY_BUDGET_MS,
  WORKSPACE_PAGE_SIZE,
} from "./workspace-scan-pages.js";
import {
  createScanTargetResolver,
  scanSourceChangedError,
  verifyFallbackScannedSnapshots,
  verifyRetainedScanLeases,
} from "./workspace-scan-target.js";

type Input = ReturnType<typeof LspInputSchema.parse>;
type Workspace = NonNullable<LspResult["workspace"]>;
type Baseline = NonNullable<Input["baseline"]>;

// 仅留诊断摘要和原生报告的问题路径。开始新扫描即撤销旧基线，失败、并发迟到或裁剪均不可建立比较。
type Scan = { scope: string; items: string[]; affected: string[]; nativeServer?: string };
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
  onIncompleteFile?: (ordinal: number) => void,
): Promise<LspResult> {
  const { workspaceRoot, abortSignal: signal } = context;
  const deadline = performance.now() + SCAN_QUERY_BUDGET_MS;
  const api = projectPathApi(workspaceRoot);
  const resolveTarget = createScanTargetResolver(context);

  const anchorRelRaw = api.relative(workspaceRoot, anchor.filePath).replaceAll("\\", "/");
  // 若 anchor.filePath 与 workspaceRoot 仅因 macOS `/var`↔`/private/var`、符号链接或 APFS 大小写不同而未命中相对路径，
  // 直接交由目标端 resolveTarget(anchor.filePath) 走 realpath 归并，避免 canonicalAnchorName 退化为 `../../../...`。
  const anchorLookup =
    anchorRelRaw && isRelativeLspPath(anchorRelRaw) ? anchorRelRaw : anchor.filePath;
  const resolvedAnchor = anchorLookup ? await resolveTarget(anchorLookup) : undefined;
  const canonicalAnchorPath = resolvedAnchor?.valid ? resolvedAnchor.filePath : anchor.filePath;
  const canonicalAnchorName = resolvedAnchor?.valid ? resolvedAnchor.file_path : anchorRelRaw;

  const preResolvedInputs = input.files
    ? await Promise.all(input.files.map((name) => resolveTarget(name)))
    : undefined;
  // 同一入口的分组复查会交错进行，按规范化后的请求文件集合隔离票据，避免同文件异名分裂基线或后一组撤销前一组基线。
  const group = preResolvedInputs
    ? [
        ...new Set(preResolvedInputs.map((item) => (item.valid ? item.file_path : item.filePath))),
      ].sort()
    : null;
  const key = createHash("sha256")
    .update(JSON.stringify([evidenceKey(context, canonicalAnchorPath), group]))
    .digest("hex");
  const prior = scans.get(key);
  const ticket: { time: number; scan?: Scan } = { time: performance.now() };
  scans.delete(key);
  if (scans.size >= 64) scans.delete(scans.keys().next().value!);
  scans.set(key, ticket);

  const leases: LspDeliveryLease[] = [];
  const leasedQueryPaths = new Set<string>();
  const unleasedHashes = new Map<string, { hash: string; onDisk: boolean }>();
  const services = new Map<string, string>();
  const canonicalByFilePath = new Map<string, string>();
  const workspace: Workspace = { scope: "files", items: [], files: [] };
  const reasons = new Set<NonNullable<LspResult["reasons"]>[number]>();

  let coldPage = false;
  const queryRaw = async (req: LspQuery, propagatePartial = true, querySignal = signal) => {
    querySignal.throwIfAborted();
    coldPage = false;
    services.delete(req.filePath);
    onDispatch?.();
    const result = lspResultSchema.parse(
      await port.query(
        { ...req, includeSourceHash: true },
        {
          signal: querySignal,
          trace: context.traceContext,
          retainDelivery: (lease) => {
            if (querySignal.aborted) return lease.release();
            leases.push(lease);
            leasedQueryPaths.add(req.filePath);
            if (lease.canonicalFilePath && isRelativeLspPath(lease.canonicalFilePath)) {
              canonicalByFilePath.set(req.filePath, lease.canonicalFilePath);
            }
          },
          onMeta: ({ serverId, reused }) => {
            if (querySignal.aborted) return;
            coldPage = reused === false;
            services.set(req.filePath, serverId);
          },
        },
      ),
    );
    querySignal.throwIfAborted();
    if (result.operation !== req.operation)
      throw Object.assign(new Error(), { code: "malformed_response" });
    if (propagatePartial && result.status === "partial") {
      reasons.add("workspace_incomplete");
      for (const reason of result.reasons ?? []) reasons.add(reason);
    }
    return result;
  };

  try {
    let paths = input.files;
    let native: Workspace | undefined;
    // 工作区二次分页不能抹掉原生报告在适配器处已发生的裁剪。
    let nativeOmitted = 0;
    let nativeTruncated = false;
    let canonicalNative: CanonicalNativeReport | undefined;
    let nativeServer: string | undefined;
    let nativeHash: string | undefined;
    const verify = new Set<string>();
    if (!paths) {
      try {
        const result = await queryRaw({
          ...anchor,
          filePath: canonicalAnchorPath,
          operation: "workspaceDiagnostics",
          position: { line: 0, character: 0 },
        });
        native = result.workspace!;
        nativeOmitted = result.omitted;
        nativeTruncated = result.truncated;
        nativeServer = services.get(canonicalAnchorPath);
        nativeHash = result.sourceHash;
        if (nativeHash && !leasedQueryPaths.has(canonicalAnchorPath)) {
          unleasedHashes.set(resolvedAnchor?.verifyPath ?? canonicalAnchorPath, {
            hash: nativeHash,
            onDisk: Boolean(resolvedAnchor?.onDisk),
          });
        }
        canonicalNative = await canonicalizeNativeWorkspaceReport(native, resolveTarget);
        paths = [...canonicalNative.canonicalFiles];
        if (native.scope !== "workspace" || canonicalNative.incomplete)
          reasons.add("workspace_incomplete");
        workspace.scope = "workspace";
        // 有些服务会列出文件却漏报其错误。只补查锚点及同一票据范围内刚刚消失的问题文件。
        const previous =
          prior &&
          nativeServer &&
          prior.scan?.nativeServer === nativeServer &&
          performance.now() - prior.time < 600_000
            ? prior.scan
            : undefined;
        const reported = canonicalNative.reportedCanonicalFiles;
        for (const name of new Set([canonicalAnchorName, ...(previous?.affected ?? [])])) {
          if (reported.has(name) && paths.includes(name)) continue;
          if (verify.size >= 20) {
            reasons.add("request_limit");
            break;
          }
          verify.add(name);
          if (!paths.includes(name)) reasons.add("workspace_incomplete");
        }
        paths = [...new Set([...verify, ...paths])];
      } catch (error) {
        if ((error as { code?: string }).code !== "unsupported_operation" || !input.line)
          throw error;
        const impact = await queryRaw({
          ...anchor,
          filePath: canonicalAnchorPath,
          operation: "impact",
          position: { line: input.line - 1, character: (input.character ?? 1) - 1 },
          symbolName: input.symbol_name,
          explicitCharacter: input.character !== undefined,
        });
        paths = [
          ...new Set([
            canonicalAnchorName,
            ...(impact.locations ?? []).map((item) => item.file_path),
          ]),
        ];
        workspace.scope = "impact";
        reasons.add("workspace_incomplete");
      }
    }

    const limit = native ? 200 : 20;
    if (paths.length > limit) reasons.add("request_limit");
    const offset = input.offset ?? 0;
    const omittedByFile = new Map<string, number>();
    let expired = false;
    for (const [index, name] of paths.slice(0, limit).entries()) {
      signal.throwIfAborted();
      if (expired) break;
      const target = await resolveTarget(name);
      const { filePath, verifyPath, onDisk } = target;
      let { file_path } = target;
      if (!target.valid || !(await context.allowLspRead?.(filePath))) {
        reasons.add("scope_filtered");
        continue;
      }
      if (workspace.files.includes(file_path)) continue;
      try {
        let pageOmitted = 0;
        let rows: Workspace["items"];
        if (!native || verify.has(file_path)) {
          const pages = await scanDiagnosticPages({
            signal,
            deadline,
            windowEnd: offset + WORKSPACE_PAGE_SIZE,
            priorCount: workspace.items.length,
            reasons,
            read: (o, querySignal) =>
              queryRaw(
                { ...anchor, filePath, operation: "diagnostics", ...(o > 0 ? { offset: o } : {}) },
                false,
                querySignal,
              ),
            firstPageDuplicate: () => {
              const metaCanonical = canonicalByFilePath.get(filePath);
              if (metaCanonical && metaCanonical.length <= 1024) {
                file_path = metaCanonical;
                const srv = services.get(filePath);
                if (srv) services.set(api.resolve(workspaceRoot, file_path), srv);
              }
              return workspace.files.includes(file_path);
            },
            coldPage: () => coldPage,
          });
          if (!pages) continue;
          if (pages.expired) {
            expired = true;
            if (input.files) onIncompleteFile?.(index + 1);
            if (!pages.rows.length) break;
          }
          const { fileHash, rows: collected } = pages;
          pageOmitted = pages.omitted;
          if (fileHash && !leasedQueryPaths.has(filePath)) {
            unleasedHashes.set(verifyPath, { hash: fileHash, onDisk });
          }
          if (native) {
            if (
              filePath === canonicalAnchorPath &&
              nativeHash &&
              fileHash &&
              nativeHash !== fileHash
            )
              throw scanSourceChangedError();
            if (collected.length || !nativeServer || services.get(filePath) !== nativeServer)
              reasons.add("workspace_incomplete");
          }
          rows = collected.map((item) => ({ ...item, file_path }));
        } else rows = canonicalNative?.itemsByCanonicalFile.get(file_path) ?? [];
        if (!(await context.allowLspRead?.(filePath))) {
          reasons.add("scope_filtered");
          continue;
        }
        workspace.files.push(file_path);
        if (pageOmitted) omittedByFile.set(file_path, pageOmitted);
        workspace.items.push(...rows);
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

    // 多文件检查期间可能撤权，最终交付前再核验已收集文件，拒绝泄漏先前读取的内容。
    for (const name of workspace.files) {
      signal.throwIfAborted();
      if (await context.allowLspRead?.(api.resolve(workspaceRoot, name))) continue;
      reasons.add("scope_filtered");
      workspace.files = workspace.files.filter((file) => file !== name);
      workspace.items = workspace.items.filter((item) => item.file_path !== name);
    }

    await verifyRetainedScanLeases(leases, signal);
    if (unleasedHashes.size > 0) {
      await verifyFallbackScannedSnapshots(context, unleasedHashes);
    }
    if (leases.some((lease) => !lease.isCurrent())) throw scanSourceChangedError();

    if (!workspace.files.length || scans.get(key) !== ticket) reasons.add("workspace_incomplete");
    workspace.files.sort(compareStringsStrict);
    workspace.items.sort(
      (a, b) => compareStringsStrict(a.file_path, b.file_path) || compareDiagnosticRows(a, b),
    );
    // 按终审允许的文件累计省略量，撤权时不能泄露诊断数。
    const size =
      workspace.items.length +
      workspace.files.reduce((total, file) => total + (omittedByFile.get(file) ?? 0), 0);
    workspace.items = workspace.items.slice(offset, offset + WORKSPACE_PAGE_SIZE);
    const omitted = Math.max(0, size - offset - workspace.items.length);
    if (omitted || offset) reasons.add("location_limit");
    signal.throwIfAborted();
    const result: LspResult = {
      operation: "workspaceDiagnostics",
      workspace,
      status: reasons.size ? "partial" : size ? "ok" : "empty",
      omitted: omitted + nativeOmitted,
      truncated: nativeTruncated || !!omitted,
      ...(reasons.size ? { reasons: [...reasons] } : {}),
    };
    if (reasons.size || !context.sessionId || scans.get(key) !== ticket) return result;
    const servers = native
      ? [nativeServer]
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
        (JSON.stringify([...legacy.files].sort(compareStringsStrict)) ===
          JSON.stringify(workspace.files) &&
          JSON.stringify(identities(legacy)) === JSON.stringify(previous.items)))
    ) {
      workspace.comparison = compareDiagnostics(previous.items, items);
    }
    if (fitForModel(result, input.compact).status !== "partial")
      ticket.scan = {
        scope,
        items,
        nativeServer,
        affected: native ? [...new Set(workspace.items.map((item) => item.file_path))] : [],
      };
    else delete workspace.comparison;
    return result;
  } finally {
    for (const lease of leases) lease.release();
  }
}
