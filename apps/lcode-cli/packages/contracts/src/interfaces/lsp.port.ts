import type { LCodeLspConnectionsChanged, LspOperation, LspResult } from "@lcode/shared";
import type { TraceContext } from "../tracing/tracer.js";

/** Register one initialized transport. Release only this instance on failure or close. */
export type LspConnectionObserver = (
  connection: LCodeLspConnectionsChanged["connections"][number],
) => () => void;

export interface LspQueryExecutionMeta {
  serverId: string;
  reused: boolean;
  batchMode?: "single" | "shared-open";
}

/**
 * 跨多次子查询（如 workspaceDiagnostics 逐文件扫描）保留的交付有效性租约：
 * 调用方必须在 finally 中调用 release() 释放登记；期间任一文件改盘、监视修订推进或槽位失效均可被终态屏障捕获。
 */
export interface LspDeliveryLease {
  /** 目标文件系统经 realpath 归一后的工作区相对路径（`/` 分隔），用于大小写不敏感或链接路径的同文件合并。 */
  readonly canonicalFilePath?: string;
  /** 同源远端租约分组键（存在时允许扫描屏障将同组租约合并到一次目标端原子终审）。 */
  readonly groupKey?: symbol;
  verifySource(): Promise<void>;
  verifyGroup?(leases: readonly LspDeliveryLease[]): Promise<void>;
  isCurrent(): boolean;
  release(): void;
}

export interface LspQueryOptions {
  signal?: AbortSignal;
  trace?: TraceContext;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  retainDelivery?: (lease: LspDeliveryLease) => void;
}

export type LspLifecycleEvent =
  | {
      type: "started";
      serverId: string;
      initDurationMs: number;
      reuse: boolean;
    }
  | {
      type: "evicted";
      serverId: string;
      reason: "idle" | "pressure" | "capacity" | "invalidated" | "closed";
    }
  | {
      type: "stderr";
      serverId: string;
      code: string;
      stderr: string;
    };

export type LspLifecycleObserver = (event: LspLifecycleEvent) => void;

export interface LspQuery {
  operation: LspOperation;
  includeSourceHash?: true;
  filePath: string;
  position: { line: number; character: number };
  /** 仅在传入 symbolName 时区分调用方是否显式提供 1-based character，防止行首同名符号误命中第 0 列。 */
  explicitCharacter?: boolean;
  query?: string;
  symbolName?: string;
  /** 0-based pagination offset for truncated location or diagnostic lists. */
  offset?: number;
  workspaceRoot: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type LspBatchQueryItem = Pick<
  LspQuery,
  "operation" | "position" | "explicitCharacter" | "query" | "symbolName" | "offset"
>;

export interface LspBatchQuery {
  filePath: string;
  includeSourceHash?: true;
  workspaceRoot: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  items: readonly LspBatchQueryItem[];
}

export type LspBatchItemOutcome = { ok: true; result: LspResult } | { ok: false; code: string };

export interface LspPort {
  /** Refresh the user policy snapshot before tool selection. Queries enforce their own admission. */
  refresh?(): Promise<void>;
  /** No process is started while selecting tools for an accepted workspace. */
  availableFor?(workspaceRoot: string): boolean;
  query(request: LspQuery, options?: LspQueryOptions): Promise<LspResult>;
  queryBatch?(request: LspBatchQuery, options?: LspQueryOptions): Promise<LspBatchItemOutcome[]>;
}
export type LspInvalidationReason = "explicit" | "shell";

export interface LspManager extends LspPort {
  invalidate(workspaceRoot?: string, reason?: LspInvalidationReason): void;
  notifyFilesChanged?(paths: readonly string[], workspaceRoot?: string): void;
  close(): Promise<void>;
}
