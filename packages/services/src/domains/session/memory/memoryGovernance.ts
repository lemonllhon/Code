import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  emptyMemoryRecallSummary,
  hasFrontmatterLockedFlag,
  normalizeRejectedMemoryText,
  summarizeMemoryRecallEffects,
  type MemoryEffectsRawLedger,
  type ProjectMemoryConsolidationRecord,
  type ProjectMemoryGovernanceSnapshot,
  type ProjectMemoryRejectedEntry,
  type ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import {
  isMemoryNotFound,
  requireMemoryDirectoryChain,
  requireMemoryFile,
} from "./projectMemoryCatalog.js";

const GOVERNANCE_FILE = "governance.json";
const EFFECTS_FILE = "effects.json";
const MAX_GOVERNANCE_BYTES = 256 * 1024;
const MAX_REJECTED = 200;
const MAX_LOCKED = 256;

interface GovernanceDiskState {
  schemaVersion: 1;
  lockedFiles: string[];
  rejected: ProjectMemoryRejectedEntry[];
  lastConsolidation?: ProjectMemoryConsolidationRecord;
}

function emptyDiskState(): GovernanceDiskState {
  return { schemaVersion: 1, lockedFiles: [], rejected: [] };
}

function sha256(buf: Buffer): string {
  return `sha256:${createHash("sha256").update(buf).digest("hex")}`;
}

async function resolveMemoryStateDir(memoryRoot: string): Promise<string> {
  const controlDir = join(dirname(memoryRoot), "memory-state");
  const resolveRelocated = async (): Promise<string | undefined> => {
    const raw = await readFile(join(controlDir, "owner.json"), "utf8");
    const parsed = JSON.parse(raw) as { rootDir?: unknown };
    if (
      typeof parsed?.rootDir === "string" &&
      isAbsolute(parsed.rootDir) &&
      relative(resolve(parsed.rootDir), resolve(memoryRoot)) !== ""
    ) {
      const normalized = process.platform === "win32" ? memoryRoot.toLowerCase() : memoryRoot;
      const key = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
      const relocated = join(controlDir, "relocated", key);
      await requireMemoryDirectoryChain(relocated);
      return relocated;
    }
    return undefined;
  };
  try {
    return (await resolveRelocated()) ?? controlDir;
  } catch (_noRelocation) {
    // 缺失或未搬迁均沿用默认 memory-state 目录。
  }
  return controlDir;
}

async function readGovernanceDisk(stateDir: string): Promise<GovernanceDiskState> {
  try {
    const raw = await readFile(join(stateDir, GOVERNANCE_FILE), "utf8");
    const obj = JSON.parse(raw) as Partial<GovernanceDiskState>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return emptyDiskState();
    const lockedFiles = Array.isArray(obj.lockedFiles)
      ? [
          ...new Set(
            obj.lockedFiles.filter((v): v is string => typeof v === "string" && v.length > 0),
          ),
        ].slice(0, MAX_LOCKED)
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
          .slice(-MAX_REJECTED)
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
  } catch (error) {
    if (isMemoryNotFound(error)) return emptyDiskState();
    return emptyDiskState();
  }
}

async function writeGovernanceDisk(stateDir: string, state: GovernanceDiskState): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(state);
  if (Buffer.byteLength(serialized, "utf8") > MAX_GOVERNANCE_BYTES) {
    throw new Error("Project Memory governance state exceeds size limit");
  }
  await atomicWritePrivateTextFile(join(stateDir, GOVERNANCE_FILE), serialized);
}

async function readEffectsLedger(stateDir: string): Promise<MemoryEffectsRawLedger | null> {
  try {
    const raw = await readFile(join(stateDir, EFFECTS_FILE), "utf8");
    const parsed = JSON.parse(raw) as MemoryEffectsRawLedger;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function readWorkspaceMemoryGovernance(
  memoryRoot: string,
  workspaceKey?: string,
  nowMs = Date.now(),
): Promise<ProjectMemoryGovernanceSnapshot> {
  const stateDir = await resolveMemoryStateDir(memoryRoot);
  const state = await readGovernanceDisk(stateDir);
  const effects = await readEffectsLedger(stateDir);
  const rejected = workspaceKey
    ? state.rejected.filter(
        (entry) => entry.workspaceKey === workspaceKey || entry.workspaceKey === "scope:root",
      )
    : state.rejected;
  return {
    lockedFiles: state.lockedFiles,
    rejected,
    ...(state.lastConsolidation
      ? {
          lastConsolidation: {
            id: state.lastConsolidation.id,
            createdAt: state.lastConsolidation.createdAt,
            ...(state.lastConsolidation.summary
              ? { summary: state.lastConsolidation.summary }
              : {}),
            operationCount: state.lastConsolidation.operations.length,
          },
        }
      : {}),
    recall: effects
      ? summarizeMemoryRecallEffects(effects, nowMs)
      : emptyMemoryRecallSummary(nowMs),
  };
}

export async function setWorkspaceMemoryFileLocked(
  memoryRoot: string,
  fileName: string,
  locked: boolean,
): Promise<{ lockedFiles: string[] }> {
  await requireMemoryFile(memoryRoot, fileName);
  const stateDir = await resolveMemoryStateDir(memoryRoot);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  return withFileLock(join(stateDir, "writer"), async () => {
    const state = await readGovernanceDisk(stateDir);
    const set = new Set(state.lockedFiles);
    if (locked) set.add(fileName);
    else set.delete(fileName);
    const lockedFiles = [...set].sort().slice(0, MAX_LOCKED);
    await writeGovernanceDisk(stateDir, { ...state, lockedFiles });
    return { lockedFiles };
  });
}

export async function rejectWorkspaceMemoryEntry(
  memoryRoot: string,
  input: { text: string; fileName?: string; workspaceKey?: string },
): Promise<{ rejected: ProjectMemoryRejectedEntry[] }> {
  const text = input.text.trim().slice(0, 1000);
  const normalized = normalizeRejectedMemoryText(text);
  const stateDir = await resolveMemoryStateDir(memoryRoot);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  return withFileLock(join(stateDir, "writer"), async () => {
    const state = await readGovernanceDisk(stateDir);
    if (!normalized) return { rejected: state.rejected };
    const scopeKey = input.workspaceKey ?? "scope:root";
    const deduped = state.rejected.filter(
      (entry) => !(entry.workspaceKey === scopeKey && entry.normalized === normalized),
    );
    deduped.push({
      id: randomUUID(),
      text,
      normalized,
      workspaceKey: scopeKey,
      ...(input.fileName ? { fileName: input.fileName } : {}),
      createdAt: Date.now(),
    });
    const rejected = deduped.slice(-MAX_REJECTED);
    await writeGovernanceDisk(stateDir, { ...state, rejected });
    return { rejected };
  });
}

export async function removeWorkspaceRejectedMemory(
  memoryRoot: string,
  id: string,
): Promise<{ rejected: ProjectMemoryRejectedEntry[] }> {
  const stateDir = await resolveMemoryStateDir(memoryRoot);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  return withFileLock(join(stateDir, "writer"), async () => {
    const state = await readGovernanceDisk(stateDir);
    const rejected = state.rejected.filter((entry) => entry.id !== id);
    await writeGovernanceDisk(stateDir, { ...state, rejected });
    return { rejected };
  });
}

export async function undoWorkspaceLastConsolidation(
  memoryRoot: string,
): Promise<ProjectMemoryUndoConsolidationResult> {
  await requireMemoryDirectoryChain(memoryRoot);
  const stateDir = await resolveMemoryStateDir(memoryRoot);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  return withFileLock(join(stateDir, "writer"), async () => {
    const state = await readGovernanceDisk(stateDir);
    const record = state.lastConsolidation;
    if (!record || record.operations.length === 0) {
      return { undoneCount: 0, skippedCount: 0, skippedFiles: [] };
    }
    let undoneCount = 0;
    const skippedFiles: ProjectMemoryUndoConsolidationResult["skippedFiles"] = [];
    for (const op of [...record.operations].reverse()) {
      const targetPath = join(memoryRoot, op.fileName);
      let currentBuf: Buffer | null = null;
      try {
        const verifiedPath = await requireMemoryFile(memoryRoot, op.fileName);
        currentBuf = await readFile(verifiedPath);
      } catch (error) {
        if (!isMemoryNotFound(error)) {
          skippedFiles.push({ fileName: op.fileName, reason: "modified_after_consolidation" });
          continue;
        }
      }
      if (
        state.lockedFiles.includes(op.fileName) ||
        (currentBuf && hasFrontmatterLockedFlag(currentBuf.toString("utf8")))
      ) {
        skippedFiles.push({ fileName: op.fileName, reason: "locked" });
        continue;
      }
      const currentHash = currentBuf ? sha256(currentBuf) : null;
      if (currentHash !== op.afterHash) {
        skippedFiles.push({ fileName: op.fileName, reason: "modified_after_consolidation" });
        continue;
      }
      if (op.kind === "created") {
        if (currentBuf) {
          await unlink(targetPath);
          undoneCount += 1;
        }
        continue;
      }
      if (op.beforeContent === undefined || op.beforeHash === null) {
        skippedFiles.push({ fileName: op.fileName, reason: "missing_snapshot" });
        continue;
      }
      const beforeBuf = Buffer.from(op.beforeContent, "utf8");
      if (sha256(beforeBuf) !== op.beforeHash) {
        skippedFiles.push({ fileName: op.fileName, reason: "missing_snapshot" });
        continue;
      }
      await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
      await atomicWritePrivateTextFile(targetPath, op.beforeContent);
      undoneCount += 1;
    }
    const { lastConsolidation: _cleared, ...rest } = state;
    await writeGovernanceDisk(stateDir, rest);
    return { undoneCount, skippedCount: skippedFiles.length, skippedFiles };
  });
}
