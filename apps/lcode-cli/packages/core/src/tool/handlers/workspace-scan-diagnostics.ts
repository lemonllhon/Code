import type { LspResult } from "@lcode/shared";
import {
  scanSourceChangedError,
  type CanonicalScanTarget,
  type DiagnosticRow,
} from "./workspace-scan-target.js";

// 使用与系统 locale 无关的纯 UTF-16 码元严格全序，确保跨 OS/跨设备远控翻页顺序与单调性校验一致。
export function compareStringsStrict(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
}

export function compareDiagnosticRows(a: DiagnosticRow, b: DiagnosticRow): number {
  return (
    a.range.start.line - b.range.start.line ||
    a.range.start.character - b.range.start.character ||
    a.range.end.line - b.range.end.line ||
    a.range.end.character - b.range.end.character ||
    a.severity - b.severity ||
    compareStringsStrict(a.source, b.source) ||
    compareStringsStrict(a.code, b.code) ||
    compareStringsStrict(a.message, b.message)
  );
}

export function diagnosticRowKey(item: DiagnosticRow): string {
  return JSON.stringify([
    item.range.start.line,
    item.range.start.character,
    item.range.end.line,
    item.range.end.character,
    item.severity,
    item.source ?? null,
    item.code ?? null,
    item.message,
  ]);
}

export interface DiagnosticBoundaryOverlap {
  key: string;
  prevTailCount: number;
  nextHeadCount: number;
  pageOffset: number;
}

export interface PaginatedFileDiagnosticsState {
  collected: DiagnosticRow[];
  expectedTotal?: number;
  priorKeys: Set<string>;
  prevPageLast?: DiagnosticRow;
  prevPageLastKey?: string;
  prevPageTailCount: number;
  inconsistent: boolean;
}

export function createPaginatedFileDiagnosticsState(): PaginatedFileDiagnosticsState {
  return { collected: [], priorKeys: new Set(), prevPageTailCount: 0, inconsistent: false };
}

/**
 * 根因：多页诊断拉取若服务端页间顺序抖动（含 Unicode 等价字符交换），先前豁免上一页末项重复导致错误接收重排页并产出虚假 A 级“已解决/新增”。
 * 修复依据：采用严格码元全序校验页内/页间单调性，记录页尾连续重复次数并对跨页边界重复返回重叠核验请求，由调用方实测证实边界重复次数。
 */
export function appendDiagnosticPage(
  state: PaginatedFileDiagnosticsState,
  diagnostics: readonly DiagnosticRow[],
  pageOffset: number,
  omitted: number,
): DiagnosticBoundaryOverlap | undefined {
  if (pageOffset === 0) {
    state.expectedTotal = diagnostics.length + omitted;
  } else if (
    state.expectedTotal !== undefined &&
    pageOffset + diagnostics.length + omitted !== state.expectedTotal
  ) {
    state.inconsistent = true;
  }

  const isMultiPage = pageOffset > 0 || omitted > 0;
  if (isMultiPage) {
    for (let i = 1; i < diagnostics.length; i++) {
      if (compareDiagnosticRows(diagnostics[i - 1]!, diagnostics[i]!) > 0) {
        state.inconsistent = true;
        break;
      }
    }
    if (
      state.prevPageLast &&
      diagnostics.length > 0 &&
      compareDiagnosticRows(state.prevPageLast, diagnostics[0]!) > 0
    ) {
      state.inconsistent = true;
    }
  }

  const currentKeys = diagnostics.map((item) => diagnosticRowKey(item));
  let nextHeadCount = 0;
  if (pageOffset > 0 && state.prevPageLastKey !== undefined) {
    while (
      nextHeadCount < currentKeys.length &&
      currentKeys[nextHeadCount] === state.prevPageLastKey
    ) {
      nextHeadCount++;
    }
  }

  for (let i = 0; i < diagnostics.length; i++) {
    const key = currentKeys[i]!;
    if (pageOffset > 0 && state.priorKeys.has(key) && i >= nextHeadCount) {
      state.inconsistent = true;
      continue;
    }
    state.collected.push(diagnostics[i]!);
  }
  const overlap: DiagnosticBoundaryOverlap | undefined =
    nextHeadCount > 0 && state.prevPageLastKey !== undefined
      ? {
          key: state.prevPageLastKey,
          prevTailCount: state.prevPageTailCount,
          nextHeadCount,
          pageOffset,
        }
      : undefined;

  for (const key of currentKeys) state.priorKeys.add(key);
  if (diagnostics.length > 0) {
    const lastKey = currentKeys[currentKeys.length - 1]!;
    let tailCount = 0;
    for (let i = currentKeys.length - 1; i >= 0 && currentKeys[i] === lastKey; i--) tailCount++;
    state.prevPageLast = diagnostics[diagnostics.length - 1];
    state.prevPageLastKey = lastKey;
    state.prevPageTailCount = tailCount;
  } else {
    state.prevPageTailCount = 0;
  }
  return overlap;
}

export async function verifyDiagnosticBoundaryOverlap(params: {
  state: PaginatedFileDiagnosticsState;
  overlap: DiagnosticBoundaryOverlap;
  expectedHash: string | undefined;
  queryPage: (offset: number) => Promise<LspResult>;
}): Promise<void> {
  const { state, overlap, expectedHash, queryPage } = params;
  const needed = overlap.prevTailCount + overlap.nextHeadCount;
  const probeOffset = overlap.pageOffset - overlap.prevTailCount;
  if (probeOffset < 0 || needed > 50) {
    state.inconsistent = true;
    return;
  }
  const probe = await queryPage(probeOffset);
  if (expectedHash !== probe.sourceHash) throw scanSourceChangedError();
  const items = probe.diagnostics ?? [];
  if (
    (state.expectedTotal !== undefined &&
      probeOffset + items.length + probe.omitted !== state.expectedTotal) ||
    items.length < needed
  ) {
    state.inconsistent = true;
    return;
  }
  for (let i = 0; i < needed; i++) {
    if (diagnosticRowKey(items[i]!) !== overlap.key) {
      state.inconsistent = true;
      return;
    }
  }
}

export interface CanonicalNativeReport {
  canonicalFiles: string[];
  itemsByCanonicalFile: Map<string, NonNullable<LspResult["workspace"]>["items"]>;
  reportedCanonicalFiles: Set<string>;
  incomplete: boolean;
}

/**
 * 根因：原生工作区报告中的诊断条目路径未与目标端规范化文件列表统一（如大小写不敏感文件系统上的 `B.ts` vs `b.ts`），导致条目在按规范路径过滤时被静默丢弃。
 * 修复依据：对 `native.files` 与 `native.items` 复用同一份目标端 `resolveTarget`，按规范身份归并并在无法经目标 `realpath` 确认异名路径时 fail-closed 标为不完整。
 */
export async function canonicalizeNativeWorkspaceReport(
  native: NonNullable<LspResult["workspace"]>,
  resolveTarget: (rawName: string) => Promise<CanonicalScanTarget>,
): Promise<CanonicalNativeReport> {
  const rawFileSet = new Set(native.files);
  const canonicalFiles: string[] = [];
  const canonicalFileSet = new Set<string>();
  const itemsByCanonicalFile = new Map<string, NonNullable<LspResult["workspace"]>["items"]>();
  let incomplete = false;

  for (const rawFile of native.files) {
    const target = await resolveTarget(rawFile);
    if (!target.valid) {
      incomplete = true;
      continue;
    }
    if (canonicalFileSet.has(target.file_path)) {
      incomplete = true;
      continue;
    }
    canonicalFileSet.add(target.file_path);
    canonicalFiles.push(target.file_path);
  }

  for (const item of native.items) {
    const target = await resolveTarget(item.file_path);
    if (!target.valid) {
      incomplete = true;
      continue;
    }
    if (!rawFileSet.has(item.file_path) && !target.onDisk) {
      incomplete = true;
    }
    if (!canonicalFileSet.has(target.file_path)) {
      incomplete = true;
      continue;
    }
    const bucket = itemsByCanonicalFile.get(target.file_path);
    const normalized = { ...item, file_path: target.file_path };
    if (bucket) bucket.push(normalized);
    else itemsByCanonicalFile.set(target.file_path, [normalized]);
  }

  return {
    canonicalFiles,
    itemsByCanonicalFile,
    reportedCanonicalFiles: new Set(itemsByCanonicalFile.keys()),
    incomplete,
  };
}
