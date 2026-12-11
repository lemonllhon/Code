import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  MaintenanceFileNameSchema,
  type ProjectMemoryChange,
  type ProjectMemoryMaintenance,
  type ProjectMemoryOperationOptions,
} from "@lcode/contracts";
import { getNodeErrorCode, nodeFileRevision, toFileSystemError } from "./file-system-common.js";
import { memoryError } from "./project-memory-io.js";
import type { MemoryJournal } from "./project-memory-journal.js";
import { checkMemoryTarget, samePath, type MemoryRoot } from "./project-memory-paths.js";
import { describeMemoryFile } from "./project-memory-stream.js";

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
    await journal.commit(
      {
        fileName,
        content: Buffer.from(input.content),
        expectedHash: input.expectedHash,
        createParents: true,
      },
      changes,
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
  const index = await describeMemoryFile(
    await checkMemoryTarget(root, "MEMORY.md"),
    options?.signal,
  );
  if ((index?.hash ?? null) !== input.indexHash)
    throw memoryError("stale_write", path, "Read the changed memory index before cleanup");
  const initial = await lstat(path);
  if (input.action === "delete_empty") {
    if (initial.size !== 0 || nodeFileRevision(initial).id !== input.revision)
      throw memoryError("stale_write", path, "Expected the inventoried zero-byte file");
  } else {
    if (input.action === "retire_merged") {
      const target = await checkMemoryTarget(root, input.target);
      const info = await lstat(target);
      if (
        samePath(path, target) ||
        (info.dev === initial.dev && info.ino === initial.ino) ||
        samePath(target, join(root.rootDir, "MEMORY.md")) ||
        !MaintenanceFileNameSchema.safeParse(input.target).success
      )
        throw memoryError("invalid_path", target, "Expected a distinct merge destination");
      const current = await describeMemoryFile(target, options?.signal);
      if (!current?.size || current.hash !== input.targetHash)
        throw memoryError("stale_write", target, "Merge destination changed or empty");
    } else if (!input.reason.trim())
      throw memoryError("invalid_path", path, "Missing retirement reason");
    if ((await describeMemoryFile(path, options?.signal))?.hash !== input.expectedHash)
      throw memoryError("stale_write", path, "Retirement source changed");
  }
  if (nodeFileRevision(await lstat(await checkedPath())).id !== nodeFileRevision(initial).id)
    throw memoryError("stale_write", path, "Retirement source changed");
  options?.signal?.throwIfAborted();
  await unlink(path);
  await checkedPath();
  try {
    await lstat(path);
  } catch (error) {
    if (getNodeErrorCode(error) === "ENOENT") return;
    throw error;
  }
  throw memoryError("stale_write", path, "Deletion could not be verified");
}
