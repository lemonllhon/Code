import { randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  MEMORY_GOVERNANCE_BYTES_LIMIT,
  MEMORY_GOVERNANCE_LOCKED_LIMIT,
  MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES,
  MEMORY_GOVERNANCE_REJECTED_LIMIT,
  type ProjectMemoryGovernancePort,
  type ProjectMemoryGovernanceState,
  type ProjectMemoryOperationOptions,
} from "@lcode/contracts";
import {
  hasFrontmatterLockedFlag,
  normalizeRejectedMemoryText,
  type ProjectMemoryConsolidationOp,
  type ProjectMemoryRejectedEntry,
  type ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import { getNodeErrorCode, hashBuffer, throwIfAborted } from "./file-system-common.js";
import { memoryError, readMemoryBytes, strictAtomicWrite } from "./project-memory-io.js";
import {
  assertMemoryRoot,
  checkMemoryTarget,
  type MemoryRoot,
} from "./project-memory-paths.js";
import { describeMemoryFile } from "./project-memory-stream.js";
import type { MemoryStore } from "./project-memory-store.js";

const GOVERNANCE_FILE = "governance.json";
export const ROOT_SCOPE_WORKSPACE_KEY = "scope:root";

type WithRoot = <T>(
  rootDir: string,
  run: (state: { store: MemoryStore }) => Promise<T>,
  options?: ProjectMemoryOperationOptions,
) => Promise<T>;

function emptyState(): ProjectMemoryGovernanceState {
  return { schemaVersion: 1, lockedFiles: [], rejected: [] };
}

export async function loadGovernanceState(root: MemoryRoot): Promise<ProjectMemoryGovernanceState> {
  const bytes = await readMemoryBytes(
    join(root.stateDir, GOVERNANCE_FILE),
    MEMORY_GOVERNANCE_BYTES_LIMIT,
    true,
  );
  if (bytes === null) return emptyState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return emptyState();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
  const obj = parsed as Partial<ProjectMemoryGovernanceState>;
  const lockedFiles = Array.isArray(obj.lockedFiles)
    ? [...new Set(obj.lockedFiles.filter((v): v is string => typeof v === "string" && v.length > 0))]
        .slice(0, MEMORY_GOVERNANCE_LOCKED_LIMIT)
    : [];
  const rejected = Array.isArray(obj.rejected)
    ? obj.rejected
        .filter(
          (entry): entry is ProjectMemoryRejectedEntry =>
            Boolean(entry) &&
            typeof entry === "object" &&
            typeof entry.id === "string" &&
            typeof entry.text === "string" &&
            typeof entry.normalized === "string" &&
            typeof entry.workspaceKey === "string" &&
            typeof entry.createdAt === "number",
        )
        .slice(-MEMORY_GOVERNANCE_REJECTED_LIMIT)
    : [];
  const lastConsolidation =
    obj.lastConsolidation &&
    typeof obj.lastConsolidation === "object" &&
    typeof obj.lastConsolidation.id === "string" &&
    Array.isArray(obj.lastConsolidation.operations)
      ? obj.lastConsolidation
      : undefined;
  return {
    schemaVersion: 1,
    lockedFiles,
    rejected,
    ...(lastConsolidation ? { lastConsolidation } : {}),
  };
}

export async function saveGovernanceState(
  root: MemoryRoot,
  state: ProjectMemoryGovernanceState,
  options?: ProjectMemoryOperationOptions,
): Promise<void> {
  throwIfAborted(options?.signal);
  let candidate: ProjectMemoryGovernanceState = state;
  let bytes = Buffer.from(JSON.stringify(candidate), "utf8");
  // 若治理快照因大文本超限，优先剥离最早操作的内联快照正文，绝不丢弃锁定与拒绝账本。
  if (bytes.length > MEMORY_GOVERNANCE_BYTES_LIMIT && candidate.lastConsolidation) {
    candidate = {
      ...candidate,
      lastConsolidation: {
        ...candidate.lastConsolidation,
        operations: candidate.lastConsolidation.operations.map(({ beforeContent: _drop, ...op }) => op),
      },
    };
    bytes = Buffer.from(JSON.stringify(candidate), "utf8");
  }
  if (bytes.length > MEMORY_GOVERNANCE_BYTES_LIMIT) {
    throw memoryError("too_large", root.rootDir, "Memory governance state exceeds size budget");
  }
  await strictAtomicWrite(join(root.stateDir, GOVERNANCE_FILE), bytes, {
    mode: 0o600,
    signal: options?.signal,
    validate: () => assertMemoryRoot(root),
  });
}

export async function isMemoryFileLocked(
  root: MemoryRoot,
  fileName: string,
  state?: ProjectMemoryGovernanceState,
): Promise<boolean> {
  const gov = state ?? (await loadGovernanceState(root));
  if (gov.lockedFiles.includes(fileName)) return true;
  try {
    const filePath = await checkMemoryTarget(root, fileName);
    const content = await readFile(filePath, "utf8");
    return hasFrontmatterLockedFlag(content);
  } catch {
    return false;
  }
}

export async function assertMemoryFileUnlocked(
  root: MemoryRoot,
  fileName: string,
): Promise<void> {
  if (await isMemoryFileLocked(root, fileName)) {
    throw memoryError(
      "stale_write",
      fileName,
      `Project Memory file is locked against automatic modification: ${fileName}`,
    );
  }
}

export async function captureMemoryBeforeText(
  root: MemoryRoot,
  fileName: string,
): Promise<{ hash: string | null; content?: string }> {
  try {
    const targetPath = await checkMemoryTarget(root, fileName);
    const buf = await readFile(targetPath);
    const hash = hashBuffer(buf);
    return buf.length <= MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES
      ? { hash, content: buf.toString("utf8") }
      : { hash };
  } catch (error) {
    if (getNodeErrorCode(error) === "ENOENT") return { hash: null };
    return { hash: null };
  }
}

export async function recordConsolidationOp(
  root: MemoryRoot,
  input: {
    batchId: string;
    summary?: string;
    operation: ProjectMemoryConsolidationOp;
  },
  options?: ProjectMemoryOperationOptions,
): Promise<void> {
  const gov = await loadGovernanceState(root);
  const existing = gov.lastConsolidation;
  const operations =
    existing && existing.id === input.batchId
      ? [...existing.operations, input.operation].slice(-40)
      : [input.operation];
  const next: ProjectMemoryGovernanceState = {
    ...gov,
    lastConsolidation: {
      id: input.batchId,
      createdAt: existing && existing.id === input.batchId ? existing.createdAt : Date.now(),
      ...(input.summary ?? existing?.summary ? { summary: input.summary ?? existing?.summary } : {}),
      operations,
    },
  };
  await saveGovernanceState(root, next, options);
}

export class MemoryGovernance implements ProjectMemoryGovernancePort {
  constructor(private readonly withRoot: WithRoot) {}

  read(
    input: Parameters<ProjectMemoryGovernancePort["read"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryGovernancePort["read"]> {
    return this.withRoot(
      input.rootDir,
      async ({ store }) => {
        const state = await loadGovernanceState(store.root);
        const rejected = input.workspaceKey
          ? state.rejected.filter(
              (entry) =>
                entry.workspaceKey === input.workspaceKey ||
                entry.workspaceKey === ROOT_SCOPE_WORKSPACE_KEY,
            )
          : state.rejected;
        return {
          lockedFiles: state.lockedFiles,
          rejected,
          ...(state.lastConsolidation ? { lastConsolidation: state.lastConsolidation } : {}),
        };
      },
      options,
    );
  }

  setLocked(
    input: Parameters<ProjectMemoryGovernancePort["setLocked"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryGovernancePort["setLocked"]> {
    return this.withRoot(
      input.rootDir,
      async ({ store }) => {
        await checkMemoryTarget(store.root, input.fileName);
        const state = await loadGovernanceState(store.root);
        const set = new Set(state.lockedFiles);
        if (input.locked) set.add(input.fileName);
        else set.delete(input.fileName);
        const lockedFiles = [...set].sort().slice(0, MEMORY_GOVERNANCE_LOCKED_LIMIT);
        await saveGovernanceState(store.root, { ...state, lockedFiles }, options);
        return { lockedFiles };
      },
      options,
    );
  }

  addRejected(
    input: Parameters<ProjectMemoryGovernancePort["addRejected"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryGovernancePort["addRejected"]> {
    return this.withRoot(
      input.rootDir,
      async ({ store }) => {
        const text = input.text.trim().slice(0, 1000);
        const normalized = normalizeRejectedMemoryText(text);
        if (!normalized) {
          const current = await loadGovernanceState(store.root);
          return { rejected: current.rejected };
        }
        const state = await loadGovernanceState(store.root);
        const deduped = state.rejected.filter(
          (entry) =>
            !(entry.workspaceKey === input.workspaceKey && entry.normalized === normalized),
        );
        deduped.push({
          id: randomUUID(),
          text,
          normalized,
          workspaceKey: input.workspaceKey,
          ...(input.fileName ? { fileName: input.fileName } : {}),
          createdAt: Date.now(),
        });
        const rejected = deduped.slice(-MEMORY_GOVERNANCE_REJECTED_LIMIT);
        await saveGovernanceState(store.root, { ...state, rejected }, options);
        return {
          rejected: rejected.filter(
            (entry) =>
              entry.workspaceKey === input.workspaceKey ||
              entry.workspaceKey === ROOT_SCOPE_WORKSPACE_KEY,
          ),
        };
      },
      options,
    );
  }

  removeRejected(
    input: Parameters<ProjectMemoryGovernancePort["removeRejected"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryGovernancePort["removeRejected"]> {
    return this.withRoot(
      input.rootDir,
      async ({ store }) => {
        const state = await loadGovernanceState(store.root);
        const rejected = state.rejected.filter((entry) => entry.id !== input.id);
        await saveGovernanceState(store.root, { ...state, rejected }, options);
        return { rejected };
      },
      options,
    );
  }

  undoLastConsolidation(
    input: Parameters<ProjectMemoryGovernancePort["undoLastConsolidation"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryGovernancePort["undoLastConsolidation"]> {
    return this.withRoot(
      input.rootDir,
      async ({ store }) => {
        const state = await loadGovernanceState(store.root);
        const record = state.lastConsolidation;
        if (!record || record.operations.length === 0) {
          return { undoneCount: 0, skippedCount: 0, skippedFiles: [] };
        }
        let undoneCount = 0;
        const skippedFiles: ProjectMemoryUndoConsolidationResult["skippedFiles"] = [];
        for (const op of [...record.operations].reverse()) {
          throwIfAborted(options?.signal);
          if (await isMemoryFileLocked(store.root, op.fileName, state)) {
            skippedFiles.push({ fileName: op.fileName, reason: "locked" });
            continue;
          }
          const targetPath = await checkMemoryTarget(store.root, op.fileName, true);
          const current = await describeMemoryFile(targetPath, options?.signal);
          const currentHash = current?.hash ?? null;
          if (currentHash !== op.afterHash) {
            skippedFiles.push({
              fileName: op.fileName,
              reason: "modified_after_consolidation",
            });
            continue;
          }
          if (op.kind === "created") {
            try {
              await unlink(targetPath);
              undoneCount += 1;
            } catch (error) {
              if (getNodeErrorCode(error) !== "ENOENT") throw error;
            }
            continue;
          }
          if (op.beforeContent === undefined || op.beforeHash === null) {
            skippedFiles.push({ fileName: op.fileName, reason: "missing_snapshot" });
            continue;
          }
          const buf = Buffer.from(op.beforeContent, "utf8");
          if (hashBuffer(buf) !== op.beforeHash) {
            skippedFiles.push({ fileName: op.fileName, reason: "missing_snapshot" });
            continue;
          }
          await strictAtomicWrite(targetPath, buf, {
            mode: 0o600,
            signal: options?.signal,
            tempDirectory: join(store.root.stateDir, "staging"),
            validate: async () => {
              await checkMemoryTarget(store.root, op.fileName);
            },
          });
          undoneCount += 1;
        }
        const { lastConsolidation: _cleared, ...rest } = state;
        await saveGovernanceState(store.root, rest, options);
        return {
          undoneCount,
          skippedCount: skippedFiles.length,
          skippedFiles,
        };
      },
      options,
    );
  }
}
