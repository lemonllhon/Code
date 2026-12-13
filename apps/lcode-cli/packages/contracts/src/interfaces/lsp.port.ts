import type { LCodeLspConnectionsChanged, LspOperation, LspResult } from "@lcode/shared";
import type { TraceContext } from "../tracing/tracer.js";

/** Register one initialized transport. Release only this instance on failure or close. */
export type LspConnectionObserver = (
  connection: LCodeLspConnectionsChanged["connections"][number],
) => () => void;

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
export interface LspPort {
  /** Refresh the user policy snapshot before tool selection. Queries enforce their own admission. */
  refresh?(): Promise<void>;
  /** No process is started while selecting tools for an accepted workspace. */
  availableFor?(workspaceRoot: string): boolean;
  query(
    request: LspQuery,
    options?: { signal?: AbortSignal; trace?: TraceContext },
  ): Promise<LspResult>;
}
export interface LspManager extends LspPort {
  invalidate(workspaceRoot?: string): void;
  close(): Promise<void>;
}
