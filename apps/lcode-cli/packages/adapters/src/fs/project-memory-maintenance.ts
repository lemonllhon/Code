import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  MEMORY_GOVERNANCE_BYTES_LIMIT,
  MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES,
  PROJECT_MEMORY_FILE_MAX_BYTES,
  MaintenanceFileNameSchema,
  type ProjectMemoryChange,
  type ProjectMemoryGovernanceState,
  type ProjectMemoryMaintenance,
  type ProjectMemoryOperationOptions,
} from "@lcode/contracts";
import type { ProjectMemoryConsolidationOp } from "@lcode/shared";
import {
  getNodeErrorCode,
  hashBuffer,
  nodeFileRevision,
  toFileSystemError,
} from "./file-system-common.js";
import { memoryError } from "./project-memory-io.js";
import {
  assertMemoryFileUnlocked,
  captureMemoryBeforeText,
  loadGovernanceState,
  recordConsolidationOp,
  saveGovernanceState,
} from "./project-memory-governance.js";
import type { MemoryJournal } from "./project-memory-journal.js";
import { checkMemoryTarget, samePath, type MemoryRoot } from "./project-memory-paths.js";
import { describeMemoryFile } from "./project-memory-stream.js";

const summary = "Memory maintenance";

async function checkUndoCapacity(
  root: MemoryRoot,
  batchId: string,
  operation: ProjectMemoryConsolidationOp,
  mergeTarget?: string,
) {
  const state = await loadGovernanceState(root);
  const previous = state.lastConsolidation?.id === batchId ? state.lastConsolidation : undefined;
  // 治理层超过 40 项会截断，超过字节预算会剥离正文。只保护本批退役快照，不影响下一批维护。
  if (!mergeTarget && !previous?.operations.some((op) => op.kind === "retired")) return state;
  if (
    operation.kind === "modified" &&
    (operation.beforeContent === undefined ||
      hashBuffer(Buffer.from(operation.beforeContent)) !== operation.beforeHash)
  )
    throw memoryError(
      "stale_write",
      operation.fileName,
      "Cannot undo another edit to this file in the retirement batch",
    );
  if (mergeTarget) {
    for (const op of previous?.operations ?? []) {
      if (
        op.kind !== "modified" ||
        (!samePath(op.fileName, mergeTarget) && !samePath(op.fileName, "MEMORY.md"))
      )
        continue;
      if (
        op.beforeContent === undefined ||
        hashBuffer(Buffer.from(op.beforeContent)) !== op.beforeHash
      )
        throw memoryError(
          "stale_write",
          op.fileName,
          "Keep the source: a previous target or index edit cannot be undone",
        );
    }
  }
  const operations = [...(previous?.operations ?? []), operation];
  const next: ProjectMemoryGovernanceState = {
    ...state,
    lastConsolidation: {
      id: batchId,
      createdAt: previous?.createdAt ?? Date.now(),
      summary,
      operations,
    },
  };
  if (
    operations.length > 40 ||
    Buffer.byteLength(JSON.stringify(next)) > MEMORY_GOVERNANCE_BYTES_LIMIT
  )
    throw memoryError(
      "too_large",
      operation.fileName,
      "Keep the source: no room for a recoverable operation in this maintenance batch",
    );
  return state;
}

export async function maintainLockedMemory(
  root: MemoryRoot,
  journal: MemoryJournal,
  changes: ProjectMemoryChange[],
  input: ProjectMemoryMaintenance,
  options?: ProjectMemoryOperationOptions,
) {
  const { fileName } = input;
  if (!MaintenanceFileNameSchema.safeParse(fileName).success)
    throw memoryError("invalid_path", fileName, "Unsafe maintenance path");
  if (input.action !== "retire_merged") await assertMemoryFileUnlocked(root, fileName);
  const maintenanceBatchId = options?.trace?.turnId
    ? `maintain:${options.trace.turnId}`
    : `maintain:${Math.floor(Date.now() / 60_000)}`;
  if (input.action === "write") {
    if (fileName.toLowerCase() === "memory.md") {
      for (const link of input.links) {
        try {
          const target = await checkMemoryTarget(root, link);
          await lstat(target);
        } catch (error) {
          throw toFileSystemError(error, join(root.rootDir, link));
        }
      }
    }
    const beforeSnap = await captureMemoryBeforeText(root, fileName);
    const content = Buffer.from(input.content);
    await checkUndoCapacity(root, maintenanceBatchId, {
      kind: input.expectedHash === null ? "created" : "modified",
      fileName,
      beforeHash: input.expectedHash,
      afterHash: hashBuffer(content),
      ...(beforeSnap.content !== undefined ? { beforeContent: beforeSnap.content } : {}),
      // journal.commit 的 changeId 为定长 UUID，必须在写入前确认预算。
      changeId: "00000000-0000-0000-0000-000000000000",
    });
    const committed = await journal.commit(
      {
        fileName,
        content,
        expectedHash: input.expectedHash,
        createParents: true,
      },
      changes,
      options,
    );
    await recordConsolidationOp(
      root,
      {
        batchId: maintenanceBatchId,
        summary,
        operation: {
          kind: committed.beforeHash === null ? "created" : "modified",
          fileName: committed.fileName,
          beforeHash: committed.beforeHash,
          afterHash: committed.afterHash,
          ...(beforeSnap.content !== undefined ? { beforeContent: beforeSnap.content } : {}),
          changeId: committed.id,
        },
      },
      options,
    );
    return;
  }
  if (/(?:^|\/)memory\.md$/iu.test(fileName))
    throw memoryError("invalid_path", fileName, "Cannot remove the memory index");
  if (changes.some((c) => c.status === "recovery-required"))
    throw memoryError("stale_write", fileName, "Memory recovery required");
  const checkedPath = () =>
    checkMemoryTarget(
      root,
      fileName,
      false,
      input.action === "delete_empty" ? "inventory-file" : "markdown",
    );
  const path = await checkedPath();
  // Core 已解析完整索引；同把根锁内复核其版本，防止索引检查与退役交错。
  const checkIndex = async () => {
    const index = await describeMemoryFile(
      await checkMemoryTarget(root, "MEMORY.md"),
      options?.signal,
    );
    if (
      (index?.hash ?? null) !== input.indexHash ||
      (input.action === "retire_merged" && !index?.size)
    )
      throw memoryError("stale_write", path, "Read the changed memory index before cleanup");
  };
  await checkIndex();
  const initial = await lstat(path);
  let checkDestination: (() => Promise<void>) | undefined;
  if (input.action === "delete_empty") {
    if (initial.size !== 0 || nodeFileRevision(initial).id !== input.revision)
      throw memoryError("stale_write", path, "Expected the inventoried zero-byte file");
  } else {
    if (input.action === "retire_merged") {
      const target = await checkMemoryTarget(root, input.target);
      const info = await lstat(target);
      if (
        samePath(path, target) ||
        initial.nlink !== 1 ||
        info.nlink !== 1 ||
        (info.dev === initial.dev && info.ino === initial.ino) ||
        /(?:^|\/)memory\.md$/iu.test(input.target) ||
        !MaintenanceFileNameSchema.safeParse(input.target).success
      )
        throw memoryError("invalid_path", target, "Expected a distinct merge destination");
      if (
        initial.size > MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES ||
        info.size > PROJECT_MEMORY_FILE_MAX_BYTES
      )
        throw memoryError(
          "too_large",
          path,
          "Merge exceeds the verification or undo snapshot limit",
        );
      await assertMemoryFileUnlocked(root, fileName);
      await assertMemoryFileUnlocked(root, input.target);
      checkDestination = async () => {
        const current = await describeMemoryFile(
          await checkMemoryTarget(root, input.target),
          options?.signal,
        );
        if (
          !current?.size ||
          current.hash !== input.targetHash ||
          nodeFileRevision(await lstat(target)).id !== nodeFileRevision(info).id
        )
          throw memoryError("stale_write", target, "Merge destination changed or empty");
      };
      await checkDestination();
    } else if (!input.reason.trim())
      throw memoryError("invalid_path", path, "Missing retirement reason");
    if ((await describeMemoryFile(path, options?.signal))?.hash !== input.expectedHash)
      throw memoryError("stale_write", path, "Retirement source changed");
  }
  const beforeRetire =
    input.action === "delete_empty" ? null : await captureMemoryBeforeText(root, fileName);
  const operation: ProjectMemoryConsolidationOp | undefined = beforeRetire?.hash
    ? {
        kind: "retired",
        fileName,
        beforeHash: beforeRetire.hash,
        afterHash: null,
        ...(beforeRetire.content !== undefined ? { beforeContent: beforeRetire.content } : {}),
      }
    : undefined;
  if (
    input.action === "retire_merged" &&
    (!operation?.beforeContent ||
      operation.beforeHash !== input.expectedHash ||
      hashBuffer(Buffer.from(operation.beforeContent)) !== input.expectedHash)
  )
    throw memoryError(
      "stale_write",
      path,
      "Keep the source: a lossless recovery snapshot is unavailable",
    );
  let restoreOnFailure: ProjectMemoryGovernanceState | undefined;
  if (operation) {
    const merging = input.action === "retire_merged";
    const earlier = await checkUndoCapacity(
      root,
      maintenanceBatchId,
      operation,
      merging ? input.target : undefined,
    );
    if (merging) {
      // 先在根锁内持久化可恢复原文，移除失败则撤销登记；只有下方确认 ENOENT 才向工具报告成功。
      await recordConsolidationOp(
        root,
        { batchId: maintenanceBatchId, summary, operation },
        options,
      );
      restoreOnFailure = earlier;
    }
  }
  try {
    if (checkDestination) {
      await checkIndex();
      await checkDestination();
    }
    if (nodeFileRevision(await lstat(await checkedPath())).id !== nodeFileRevision(initial).id)
      throw memoryError("stale_write", path, "Retirement source changed");
    options?.signal?.throwIfAborted();
    await unlink(path);
  } catch (error) {
    if (restoreOnFailure) await saveGovernanceState(root, restoreOnFailure);
    throw error;
  }
  await checkedPath();
  try {
    await lstat(path);
  } catch (error) {
    if (getNodeErrorCode(error) === "ENOENT") {
      if (operation && !restoreOnFailure) {
        await recordConsolidationOp(
          root,
          { batchId: maintenanceBatchId, summary, operation },
          options,
        );
      }
      return;
    }
    throw error;
  }
  throw memoryError("stale_write", path, "Deletion could not be verified");
}
