import { createHash } from "node:crypto";
import type { LspDeliveryLease, LspInputSchema, LspPort, LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isRelativeLspPath, LSP_MAX_OFFSET, lspResultSchema } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";
import { evidenceKey } from "./lsp-evidence.js";
import { fitForModel } from "./lsp-format.js";
import {
  appendDiagnosticPage,
  canonicalizeNativeWorkspaceReport,
  compareDiagnosticRows,
  compareStringsStrict,
  createPaginatedFileDiagnosticsState,
  verifyDiagnosticBoundaryOverlap,
  type CanonicalNativeReport,
} from "./workspace-scan-diagnostics.js";
import {
  createScanTargetResolver,
  scanSourceChangedError,
  verifyFallbackScannedSnapshots,
  verifyRetainedScanLeases,
} from "./workspace-scan-target.js";

type Input = ReturnType<typeof LspInputSchema.parse>;
type Workspace = NonNullable<LspResult["workspace"]>;
type Baseline = NonNullable<Input["baseline"]>;

// 单次内部续页上限与协议 offset 上限保持一致，防止 10_051+ 诊断在续页时请求超过协议 max(10000) 触发 protocol_error。
const MAX_SCAN_DIAGNOSTICS = LSP_MAX_OFFSET + 50;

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
): Promise<LspResult> {
  const { workspaceRoot, abortSignal: signal } = context;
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

  const queryRaw = async (req: LspQuery, propagatePartial = true) => {
    signal.throwIfAborted();
    services.delete(req.filePath);
    onDispatch?.();
    const result = lspResultSchema.parse(
      await port.query(
        { ...req, includeSourceHash: true },
        {
          signal,
          trace: context.traceContext,
          retainDelivery: (lease) => {
            leases.push(lease);
            leasedQueryPaths.add(req.filePath);
            if (lease.canonicalFilePath && isRelativeLspPath(lease.canonicalFilePath)) {
              canonicalByFilePath.set(req.filePath, lease.canonicalFilePath);
            }
          },
          onMeta: ({ serverId }) => {
            services.set(req.filePath, serverId);
          },
        },
      ),
    );
    signal.throwIfAborted();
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
    for (const name of paths.slice(0, limit)) {
      signal.throwIfAborted();
      const target = await resolveTarget(name);
      const { filePath, verifyPath, onDisk } = target;
      let { file_path } = target;
      if (!target.valid || !(await context.allowLspRead?.(filePath))) {
        reasons.add("scope_filtered");
        continue;
      }
      if (workspace.files.includes(file_path)) continue;
      try {
        let rows: Workspace["items"];
        if (!native || verify.has(file_path)) {
          // 根因：单文件 diagnostics 每页上限 50 条，此前汇总层未校验页间顺序漂移且续页上限超过协议 max(10000)。
          // 修复依据：单文件按页继续拉取并校验跨页顺序、总数一致与去重，翻页前硬性对齐 LSP_MAX_OFFSET，漂移或截断时明确标为 workspace_incomplete。
          const pageState = createPaginatedFileDiagnosticsState();
          let pageOffset = 0;
          let fileHash: string | undefined;
          const queryDiagPage = (o: number) =>
            queryRaw(
              { ...anchor, filePath, operation: "diagnostics", ...(o > 0 ? { offset: o } : {}) },
              false,
            );
          for (;;) {
            const single = await queryDiagPage(pageOffset);
            const diagnostics = single.diagnostics!;
            if (pageOffset === 0) {
              fileHash = single.sourceHash;
              const metaCanonical = canonicalByFilePath.get(filePath);
              if (metaCanonical && metaCanonical.length <= 1024) {
                file_path = metaCanonical;
                const canonicalFull = api.resolve(workspaceRoot, file_path);
                const srv = services.get(filePath);
                if (srv) services.set(canonicalFull, srv);
              }
              if (workspace.files.includes(file_path)) break;
            } else if (fileHash !== single.sourceHash) {
              throw scanSourceChangedError();
            }
            if (single.status === "partial") {
              const nonPageReasons = (single.reasons ?? []).filter((r) => r !== "location_limit");
              const canContinuePaging =
                nonPageReasons.length === 0 &&
                Boolean(single.reasons?.includes("location_limit")) &&
                single.omitted > 0 &&
                diagnostics.length > 0;
              if (!canContinuePaging) {
                reasons.add("workspace_incomplete");
                for (const reason of single.reasons ?? []) reasons.add(reason);
              }
            }
            const overlap = appendDiagnosticPage(
              pageState,
              diagnostics,
              pageOffset,
              single.omitted,
            );
            if (overlap && !pageState.inconsistent) {
              await verifyDiagnosticBoundaryOverlap({
                state: pageState,
                overlap,
                expectedHash: fileHash,
                queryPage: queryDiagPage,
              });
            }
            if (single.omitted <= 0 || diagnostics.length === 0) break;
            const nextOffset = pageOffset + diagnostics.length;
            if (
              workspace.items.length + pageState.collected.length >= MAX_SCAN_DIAGNOSTICS ||
              nextOffset > LSP_MAX_OFFSET
            ) {
              reasons.add("workspace_incomplete");
              reasons.add("location_limit");
              break;
            }
            pageOffset = nextOffset;
          }
          if (workspace.files.includes(file_path)) continue;
          if (pageState.inconsistent) reasons.add("workspace_incomplete");
          const collected = [...pageState.collected].sort(compareDiagnosticRows);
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
