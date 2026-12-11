import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import {
  createFileSystemError,
  isFileSystemPortError,
  type FileSystemOperationOptions,
  type FileSystemRemoveFileRequest,
  type FileSystemRemoveFileResult,
  type FileSystemRevision,
  type FileSystemWriteTextRequest,
  type FileSystemWriteTextResult,
} from "@lcode/contracts";
import { applyRequestedLineEndings, encodeTextContent } from "./text-metadata.js";
import { LCODE_PROMPT_LIBRARY_FILE_ENV } from "@lcode/shared";
import { createInstructionFileOperations } from "@lcode/shared/node";
import { strictAtomicWrite } from "./project-memory-io.js";
import { maybeThrowStorageFsFault } from "../storage/fs-fault-injection.js";
import {
  getNodeErrorCode,
  hashBuffer,
  resolveAbsoluteRequestPath,
  nodeFileRevision,
  revisionId,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";

export async function writeTextFile(
  request: FileSystemWriteTextRequest,
  options: FileSystemOperationOptions = {},
): Promise<FileSystemWriteTextResult> {
  const path = resolveAbsoluteRequestPath(request.path);
  const encoding = request.encoding ?? "utf8";
  const textContent = applyRequestedLineEndings(request.content, request.lineEndings);
  const content = encodeTextContent({ content: textContent, encoding, path });

  try {
    throwIfAborted(options.signal ?? options.context?.abortSignal);
    if (request.expectedMissing && request.expectedRevision) {
      throw createFileSystemError({
        code: "stale_write",
        path,
        message: "expectedMissing and expectedRevision are mutually exclusive",
      });
    }
    if (request.expectedRevision) {
      await assertExpectedRevision(path, request.expectedRevision);
    }

    if (request.createParents) {
      maybeThrowStorageFsFault({ operation: "mkdir", path: dirname(path) });
      await mkdir(dirname(path), { recursive: true });
    }

    const library = process.env[LCODE_PROMPT_LIBRARY_FILE_ENV];
    if (
      basename(path) === "AGENTS.md" &&
      library &&
      isAbsolute(library) &&
      encoding === "utf8" &&
      content.length <= 131072 &&
      (request.expectedRevision?.hash || request.expectedMissing)
    ) {
      // 会话 Edit/Write 与设置端共享目标锁、全文件版本与回执，跨进程竞态只准入一个写者。
      const operations = createInstructionFileOperations(library, async (target, body, opts) => {
        const mode = (
          await lstat(target).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== "ENOENT") throw e;
          })
        )?.mode;
        await strictAtomicWrite(target, Buffer.from(body), {
          expectedMissing: opts.createOnly,
          validate: opts.beforeRename,
          mode: mode === undefined ? 0o666 & ~process.umask() : mode,
          signal: options.signal ?? options.context?.abortSignal,
        });
      });
      const scope = {
        kind: "project",
        workingDirectory: dirname(path),
        memberRoot: dirname(path),
        target: "directory",
      } as const;
      const expectedRevision = request.expectedMissing
        ? null
        : request.expectedRevision!.hash!.replace(/^sha256:/u, "");
      await operations.saveInstructionFile({
        scope,
        expectedPath: path,
        expectedRevision,
        operationId: randomUUID(),
        content: content.toString("utf8"),
      });
    } else if (request.expectedMissing) {
      // 新字段即使在根外也必须排他发布；旧调用保持原有 atomic/非 atomic 语义。
      await strictAtomicWrite(path, content, {
        expectedMissing: true,
        mode: 0o666,
        signal: options.signal ?? options.context?.abortSignal,
      });
    } else if (request.atomic ?? true) {
      await atomicWrite(path, content);
    } else {
      maybeThrowStorageFsFault({ operation: "writeFile", path });
      await writeFile(path, content);
    }

    const info = await stat(path);
    return {
      path,
      bytesWritten: content.byteLength,
      revision: { ...nodeFileRevision(info), hash: hashBuffer(content) },
    };
  } catch (error) {
    throw toFileSystemError(error, path);
  }
}

export async function removeFile(
  request: FileSystemRemoveFileRequest,
  options?: { signal?: AbortSignal },
): Promise<FileSystemRemoveFileResult> {
  const path = resolveAbsoluteRequestPath(request.path);

  try {
    throwIfAborted(options?.signal);
    maybeThrowStorageFsFault({ operation: "rm", path });
    await unlink(path);
    return { path, removed: true };
  } catch (error) {
    const normalized = toFileSystemError(error, path);
    if (
      request.missingOk === true &&
      isFileSystemPortError(normalized) &&
      normalized.code === "not_found"
    ) {
      return { path, removed: false };
    }
    throw normalized;
  }
}

async function assertExpectedRevision(path: string, expected: FileSystemRevision): Promise<void> {
  const info = await stat(path);
  // 旧已读快照仍按原来可证明的版本校验，新快照能区分保留 mtime 的替换。
  const matches =
    nodeFileRevision(info).id === expected.id ||
    revisionId(info.mtimeMs, info.size) === expected.id;
  if (!matches) {
    throw createFileSystemError({
      code: "stale_write",
      path,
      message: `File changed since it was read: ${path}`,
    });
  }
}

class SymlinkWriteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SymlinkWriteRefusedError";
  }
}

async function atomicWrite(path: string, content: Buffer): Promise<void> {
  let existingMode: number | undefined;

  try {
    const targetInfo = await lstat(path);
    if (targetInfo.isSymbolicLink()) {
      throw new SymlinkWriteRefusedError(
        `Refusing to write through symlink: ${path}. Resolve the symlink and pass the real target path explicitly.`,
      );
    }
    existingMode = targetInfo.mode;
  } catch (error) {
    if (getNodeErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }

  const tempPath = `${path}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;

  try {
    const handle = await open(
      tempPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    );
    try {
      await handle.writeFile(content);
      if (existingMode !== undefined) {
        // 原子写会用临时文件 inode 覆盖目标文件；必须先复制原文件权限，避免抹掉脚本执行位。
        await handle.chmod(existingMode);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }

    await rename(tempPath, path);
  } catch {
    await unlink(tempPath).catch(() => undefined);
    const fallbackHandle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    ).catch((error: unknown) => {
      if (getNodeErrorCode(error) === "ELOOP") {
        throw new SymlinkWriteRefusedError(
          `Refusing to write through symlink: ${path} (O_NOFOLLOW)`,
        );
      }
      throw error;
    });

    try {
      await fallbackHandle.writeFile(content);
      await fallbackHandle.sync();
    } finally {
      await fallbackHandle.close();
    }
  }
}
