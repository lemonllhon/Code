// Node FileSystem Adapter — port facade; operations share the existing adapter options.
import { mkdir, realpath, stat, lstat } from "node:fs/promises";
import {
  createFileSystemError,
  type FileSystemPort,
  type FileSystemOperationOptions,
  type FileSystemCreateDirectoryRequest,
  type FileSystemCreateDirectoryResult,
  type FileSystemRealpathRequest,
  type FileSystemRealpathResult,
  type FileSystemReadBytesRequest,
  type FileSystemReadBytesResult,
  type FileSystemReadTextRequest,
  type FileSystemReadTextRangeRequest,
  type FileSystemReadTextRangeResult,
  type FileSystemReadTextResult,
  type FileSystemListDirectoryRequest,
  type FileSystemListDirectoryResult,
  type FileSystemRemoveFileRequest,
  type FileSystemRemoveFileResult,
  type FileSystemSearchFilesRequest,
  type FileSystemSearchFilesResult,
  type FileSystemSearchTextRequest,
  type FileSystemSearchTextResult,
  type FileSystemStatRequest,
  type FileSystemStatResult,
  type FileSystemWriteTextRequest,
  type FileSystemWriteTextResult,
} from "@lcode/contracts";
import { maybeThrowStorageFsFault } from "../storage/fs-fault-injection.js";
import { listNodeDirectoryEntries } from "./directory-listing.js";
import {
  nodeKind,
  resolveAbsoluteRequestPath,
  nodeFileRevision,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";
import { readBinaryFile, readTextFile, readTextFileRange } from "./file-read.js";
import { removeFile, writeTextFile } from "./file-write.js";
import { NodeProjectMemory } from "./project-memory.js";
import { searchFilesWithRipgrep as searchFiles } from "./ripgrep-file-search.js";
import { searchTextWithRipgrep } from "./ripgrep-search.js";
import {
  hasRipgrepTestOverride,
  setRipgrepTimeoutMsForTests,
  setRipgrepWorkerFactoryForTests,
} from "./ripgrep-worker.js";
import {
  trySearchFilesViaNativeVfs,
  trySearchTextViaNativeVfs,
  type NativeVfsSearchDelegate,
} from "./vfs-native-search.js";

export {
  setRipgrepTimeoutMsForTests,
  setRipgrepWorkerFactoryForTests,
  type NativeVfsSearchDelegate,
};

export interface NodeFileSystemAdapterOptions {
  /** @deprecated javascript is a compatibility alias for the isolated ripgrep backend. */
  textSearchEngine?: "ripgrep" | "javascript";
  /** 同步写穿透钩子：CreateDirectory / Write / Edit / Remove 完成后立即失效执行层 VFS 缓存。 */
  onPathsMutated?: (paths: readonly string[]) => void | Promise<void>;
  /** 可选原生 VFS 搜索委托（lcode-execd vfs_glob / vfs_grep），未配置或不可用时回退 ripgrep。 */
  nativeSearch?: NativeVfsSearchDelegate;
}

export class NodeFileSystemAdapter implements FileSystemPort {
  readonly projectMemory: NodeProjectMemory;

  constructor(private readonly options: NodeFileSystemAdapterOptions = {}) {
    this.projectMemory = new NodeProjectMemory({
      onPathsMutated: this.options.onPathsMutated,
    });
  }

  private async notifyMutated(path: string): Promise<void> {
    if (!this.options.onPathsMutated) return;
    try {
      await this.options.onPathsMutated([path]);
    } catch {
      // Cache invalidation must never turn a committed disk write into a failure.
    }
  }

  async createDirectory(
    request: FileSystemCreateDirectoryRequest,
  ): Promise<FileSystemCreateDirectoryResult> {
    await this.projectMemory.guardOrdinaryMutation(request.path, "mkdir");
    const path = resolveAbsoluteRequestPath(request.path);
    try {
      maybeThrowStorageFsFault({ operation: "mkdir", path });
      await mkdir(path, { recursive: true });
      await this.notifyMutated(path);
      return { path };
    } catch (error) {
      throw toFileSystemError(error, path);
    }
  }

  async stat(request: FileSystemStatRequest): Promise<FileSystemStatResult> {
    const path = resolveAbsoluteRequestPath(request.path);
    try {
      const info = await (request.followSymlinks === false ? lstat(path) : stat(path));
      const kind = nodeKind(info);
      return {
        path,
        kind,
        ...(request.followSymlinks === false ? { symlinkChecked: true } : {}),
        sizeBytes: info.size,
        mtimeMs: info.mtimeMs,
        revision: kind === "file" ? nodeFileRevision(info) : undefined,
      };
    } catch (error) {
      throw toFileSystemError(error, path);
    }
  }

  async realpath(request: FileSystemRealpathRequest): Promise<FileSystemRealpathResult> {
    const path = resolveAbsoluteRequestPath(request.path);
    try {
      return { path: await realpath(path) };
    } catch (error) {
      throw toFileSystemError(error, path);
    }
  }

  async readTextFile(request: FileSystemReadTextRequest): Promise<FileSystemReadTextResult> {
    return readTextFile(request);
  }

  async readBinaryFile(request: FileSystemReadBytesRequest): Promise<FileSystemReadBytesResult> {
    return readBinaryFile(request);
  }

  async readTextFileRange(
    request: FileSystemReadTextRangeRequest,
    options?: { signal?: AbortSignal },
  ): Promise<FileSystemReadTextRangeResult> {
    return readTextFileRange(request, options);
  }

  async writeTextFile(
    request: FileSystemWriteTextRequest,
    options: FileSystemOperationOptions = {},
  ): Promise<FileSystemWriteTextResult> {
    const result =
      (await this.projectMemory.write(request, options)) ?? (await writeTextFile(request, options));
    await this.notifyMutated(result.path);
    return result;
  }

  async removeFile(
    request: FileSystemRemoveFileRequest,
    options?: { signal?: AbortSignal },
  ): Promise<FileSystemRemoveFileResult> {
    await this.projectMemory.guardOrdinaryMutation(request.path, "remove");
    const result = await removeFile(request, options);
    await this.notifyMutated(result.path);
    return result;
  }

  async searchFiles(
    request: FileSystemSearchFilesRequest,
    options?: { signal?: AbortSignal },
  ): Promise<FileSystemSearchFilesResult> {
    if (this.options.nativeSearch && !hasRipgrepTestOverride()) {
      const native = await trySearchFilesViaNativeVfs(this.options.nativeSearch, request, options);
      if (native) return native;
    }
    const fallback = await searchFiles(request, options);
    return { ...fallback, backend: fallback.backend ?? "ripgrep" };
  }

  async listDirectory(
    request: FileSystemListDirectoryRequest,
    options?: { signal?: AbortSignal },
  ): Promise<FileSystemListDirectoryResult> {
    const path = resolveAbsoluteRequestPath(request.path);
    const startedAt = Date.now();

    try {
      throwIfAborted(options?.signal);
      const info = await stat(path);
      if (!info.isDirectory()) {
        throw createFileSystemError({
          code: "not_file",
          path,
          message: `Directory listing path must be a directory: ${path}`,
        });
      }

      const listed = await listNodeDirectoryEntries({
        page: request.page,
        ...(request.limit === undefined ? {} : { limit: request.limit }),
        path,
        ...(options?.signal ? { signal: options.signal } : {}),
      });

      return {
        path,
        durationMs: Math.max(0, Date.now() - startedAt),
        entries: listed.entries,
        numEntries: listed.entries.length,
        truncated: listed.truncated,
        ...(listed.nextPage ? { nextPage: listed.nextPage } : {}),
      };
    } catch (error) {
      throw toFileSystemError(error, path);
    }
  }

  async searchText(
    request: FileSystemSearchTextRequest,
    options?: { signal?: AbortSignal },
  ): Promise<FileSystemSearchTextResult> {
    const path = resolveAbsoluteRequestPath(request.path);
    const normalizedRequest = request.path === path ? request : { ...request, path };

    try {
      if (this.options.nativeSearch && !hasRipgrepTestOverride()) {
        const native = await trySearchTextViaNativeVfs(
          this.options.nativeSearch,
          normalizedRequest,
          options?.signal,
        );
        if (native) return native;
      }
      const fallback = await searchTextWithRipgrep(normalizedRequest, options?.signal);
      return { ...fallback, backend: fallback.backend ?? "ripgrep" };
    } catch (error) {
      throw toFileSystemError(error, path);
    }
  }
}

export function createNodeFileSystemAdapter(
  options: NodeFileSystemAdapterOptions = {},
): NodeFileSystemAdapter {
  return new NodeFileSystemAdapter(options);
}
