import type { LspOperation, LspResult } from "@lcode/shared";
import type { TraceContext } from "../tracing/tracer.js";
export interface LspQuery {
  operation: LspOperation;
  filePath: string;
  position: { line: number; character: number };
  workspaceRoot: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}
export interface LspPort {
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
