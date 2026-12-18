import type {
  ProjectMemoryConsolidationRecord,
  ProjectMemoryRejectedEntry,
  ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import type { ProjectMemoryOperationOptions } from "./project-memory.port.js";

export const MEMORY_GOVERNANCE_BYTES_LIMIT = 256 * 1024;
export const MEMORY_GOVERNANCE_REJECTED_LIMIT = 200;
export const MEMORY_GOVERNANCE_LOCKED_LIMIT = 256;
export const MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES = 64 * 1024;

export interface ProjectMemoryGovernanceState {
  schemaVersion: 1;
  lockedFiles: string[];
  rejected: ProjectMemoryRejectedEntry[];
  lastConsolidation?: ProjectMemoryConsolidationRecord;
}

export interface ProjectMemoryGovernancePort {
  read(
    input: { rootDir: string; workspaceKey?: string },
    options?: ProjectMemoryOperationOptions,
  ): Promise<{
    lockedFiles: string[];
    rejected: ProjectMemoryRejectedEntry[];
    lastConsolidation?: ProjectMemoryConsolidationRecord;
  }>;
  setLocked(
    input: { rootDir: string; fileName: string; locked: boolean },
    options?: ProjectMemoryOperationOptions,
  ): Promise<{ lockedFiles: string[] }>;
  addRejected(
    input: { rootDir: string; workspaceKey: string; text: string; fileName?: string },
    options?: ProjectMemoryOperationOptions,
  ): Promise<{ rejected: ProjectMemoryRejectedEntry[] }>;
  removeRejected(
    input: { rootDir: string; id: string },
    options?: ProjectMemoryOperationOptions,
  ): Promise<{ rejected: ProjectMemoryRejectedEntry[] }>;
  undoLastConsolidation(
    input: { rootDir: string },
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryUndoConsolidationResult>;
}
