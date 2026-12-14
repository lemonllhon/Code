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

export interface LspQueryOptions {
  signal?: AbortSignal;
  trace?: TraceContext;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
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
  query?: string;
  symbolName?: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type LspBatchQueryItem = Pick<LspQuery, "operation" | "position" | "query" | "symbolName">;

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
export interface LspManager extends LspPort {
  invalidate(workspaceRoot?: string): void;
  notifyFilesChanged?(paths: readonly string[], workspaceRoot?: string): void;
  close(): Promise<void>;
}
