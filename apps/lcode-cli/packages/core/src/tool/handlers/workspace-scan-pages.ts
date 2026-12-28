import { LSP_MAX_OFFSET, type LspResult } from "@lcode/shared";
import {
  appendDiagnosticPage,
  createPaginatedFileDiagnosticsState,
  verifyDiagnosticBoundaryOverlap,
} from "./workspace-scan-diagnostics.js";
import { scanSourceChangedError } from "./workspace-scan-target.js";

// 60 秒工具预算还包括权限复核、远端租约终审和序列化，不能全花在逐文件续页上。
export const SCAN_QUERY_BUDGET_MS = 52_000;
export const WORKSPACE_PAGE_SIZE = 100;
class ScanDeadline extends Error {}

type PageReader = (offset: number, signal: AbortSignal) => Promise<LspResult>;

async function readBefore(deadline: number, parent: AbortSignal, read: PageReader, offset: number) {
  parent.throwIfAborted();
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new ScanDeadline();
  // 本地和远端交付租约均会继续使用本页的信号。截止时只取消在途读取，不能使前序页失效。
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new ScanDeadline();
      reject(error);
      controller.abort(error);
    }, remaining);
  });
  try {
    return await Promise.race([limit, read(offset, signal)]);
  } finally {
    clearTimeout(timer);
  }
}

export async function scanDiagnosticPages(options: {
  signal: AbortSignal;
  deadline: number;
  windowEnd: number;
  priorCount: number;
  reasons: Set<NonNullable<LspResult["reasons"]>[number]>;
  read: PageReader;
  firstPageDuplicate: () => boolean;
  coldPage: () => boolean;
}) {
  const { signal, deadline, reasons } = options;
  const queryPage = (offset: number) => readBefore(deadline, signal, options.read, offset);
  const state = createPaginatedFileDiagnosticsState();
  let fileHash: string | undefined;
  let offset = 0;
  let verified = 0;
  let remaining = 0;
  let expired = false;
  let omitted = 0;
  try {
    for (;;) {
      const page = await queryPage(offset);
      const diagnostics = page.diagnostics!;
      if (offset === 0) {
        fileHash = page.sourceHash;
        if (options.firstPageDuplicate()) return;
      } else if (fileHash !== page.sourceHash) throw scanSourceChangedError();
      const paginated =
        page.reasons?.length === 1 &&
        page.reasons[0] === "location_limit" &&
        page.omitted > 0 &&
        diagnostics.length > 0;
      if (page.status === "partial" && !paginated) {
        reasons.add("workspace_incomplete");
        for (const reason of page.reasons ?? []) reasons.add(reason);
      }
      const cold = options.coldPage();
      const overlap = appendDiagnosticPage(state, diagnostics, offset, page.omitted);
      if (overlap && !state.inconsistent)
        await verifyDiagnosticBoundaryOverlap({
          state,
          overlap,
          expectedHash: fileHash,
          queryPage,
        });
      verified = state.collected.length;
      remaining = page.omitted;
      if (!remaining || !diagnostics.length) break;
      // 单文件按同一严格全序返回，每个文件窗口之外的行不可能进入工作区当前页。
      // 仅在续页仍冷启且哈希、顺序、总数和边界一致时省下后续进程启动。
      if (
        offset &&
        cold &&
        fileHash &&
        paginated &&
        !state.inconsistent &&
        verified >= options.windowEnd
      ) {
        omitted = remaining;
        break;
      }
      offset += diagnostics.length;
      if (options.priorCount + verified >= LSP_MAX_OFFSET + 50 || offset > LSP_MAX_OFFSET) {
        reasons.add("workspace_incomplete");
        reasons.add("location_limit");
        break;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof ScanDeadline)) throw error;
    expired = true;
    // 页边界复核可能被截止中断，丢弃尚未核验的当前页，保留上一个已知计数。
    state.collected.length = verified;
    if (!state.inconsistent) omitted = remaining;
    reasons.add("workspace_incomplete");
    reasons.add("request_limit");
  }
  if (state.inconsistent) reasons.add("workspace_incomplete");
  return { rows: state.collected, fileHash, omitted, expired };
}
