import { stat } from "node:fs/promises";
import { maintainLockedMemory } from "./project-memory-maintenance.js";
import { join } from "node:path";
import { previewProjectMemoryUndo } from "./project-memory-preview.js";
import { withFileLock, prepareProjectMemoryStorage } from "@lcode/shared/node";
import type {
  FileSystemOperationOptions,
  FileSystemWriteTextRequest,
  FileSystemWriteTextResult,
  ProjectMemoryChange,
  ProjectMemoryOperationOptions,
  ProjectMemoryPort,
  ProjectMemoryReview,
} from "@lcode/contracts";
import {
  nodeFileRevision,
  revisionId,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";
import { memoryError } from "./project-memory-io.js";
import { MemoryJournal } from "./project-memory-journal.js";
import {
  assertMemoryRoot,
  checkLockPath,
  contained,
  memoryRelativePath,
  MemoryRootRegistry,
  prepareMemoryRoot,
  samePath,
  type MemoryRoot,
} from "./project-memory-paths.js";
import { MemoryStore } from "./project-memory-store.js";
import { MemoryEffects } from "./project-memory-effects.js";
import { MemoryGovernance } from "./project-memory-governance.js";
import { MemoryLearning } from "./project-memory-learning.js";
import { readMemoryContentPage } from "./project-memory-content.js";
import {
  applyLockedMemoryReview,
  projectReview,
  saveLockedMemoryReview,
} from "./project-memory-review-projection.js";
import { readMemoryHistoryPage } from "./project-memory-history-page.js";
import { iterateMemoryContentPages } from "./project-memory-content-stream.js";
import { guardOrdinaryMemoryMutation } from "./project-memory-guard.js";
import { applyRequestedLineEndings, encodeTextContent } from "./text-metadata.js";

const FULL_HASH = /^sha256:[a-f0-9]{64}$/u;
interface LockedMemory {
  store: MemoryStore;
  journal: MemoryJournal;
  changes: ProjectMemoryChange[];
}

export interface NodeProjectMemoryOptions {
  /** 同步写穿透钩子：后台 applyReview / undoChange / prepareStorage 落盘后立即失效执行层 VFS 缓存。 */
  onPathsMutated?: (paths: readonly string[]) => void | Promise<void>;
}

export class NodeProjectMemory implements ProjectMemoryPort {
  constructor(private readonly options: NodeProjectMemoryOptions = {}) {}

  private async notifyMutated(path: string): Promise<void> {
    if (!this.options.onPathsMutated) return;
    try {
      await this.options.onPathsMutated([path]);
    } catch {
      // Cache invalidation must never turn a committed memory mutation into a failure.
    }
  }

  readonly iterateContentPages: NonNullable<ProjectMemoryPort["iterateContentPages"]> = (
    input,
    options,
  ) => iterateMemoryContentPages(this.registry.get(input.rootDir), input, options);
  readonly listHistoryPage: NonNullable<ProjectMemoryPort["listHistoryPage"]> = (input, options) =>
    this.locked(
      this.registry.get(input.rootDir),
      ({ store, changes }) => readMemoryHistoryPage(store, changes, input, options?.signal),
      options,
    );
  async readContentPage(
    input: Parameters<NonNullable<ProjectMemoryPort["readContentPage"]>>[0],
    options?: ProjectMemoryOperationOptions,
  ) {
    return readMemoryContentPage(this.registry.get(input.rootDir), input, options);
  }
  prepareStorage: NonNullable<ProjectMemoryPort["prepareStorage"]> = async (input) => {
    const result = await prepareProjectMemoryStorage(input);
    if (result.copiedCount > 0) {
      await this.notifyMutated(result.rootDir);
    }
    return result;
  };
  private readonly registry = new MemoryRootRegistry();
  readonly effects = new MemoryEffects(async (rootDir, operation, options) =>
    this.locked(this.registry.get(rootDir), operation, options),
  );
  readonly learning = new MemoryLearning((rootDir, operation, options) =>
    this.locked(this.registry.get(rootDir), operation, options),
  );
  readonly governance = new MemoryGovernance((rootDir, operation, options) =>
    this.locked(this.registry.get(rootDir), operation, options),
  );

  async registerRoot(rootDir: string): Promise<void> {
    try {
      let existing: MemoryRoot | undefined;
      try {
        existing = this.registry.get(rootDir);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "unsupported"))
          throw error;
      }
      if (existing) {
        await this.locked(existing, async () => {});
        return;
      }
      const root = await prepareMemoryRoot(rootDir);
      for (const other of this.registry.roots.values()) {
        if (
          contained(other.rootDir, root.rootDir) ||
          contained(root.rootDir, other.rootDir) ||
          samePath(root.controlDir, other.controlDir) ||
          contained(other.controlDir, root.rootDir) ||
          contained(root.controlDir, other.rootDir)
        ) {
          throw memoryError(
            "invalid_path",
            rootDir,
            "Project Memory roots and control directories must not overlap",
          );
        }
      }
      await this.locked(root, async () => {});
      this.registry.roots.set(root.rootDir, root);
    } catch (error) {
      throw toFileSystemError(error, rootDir);
    }
  }

  private async locked<T>(
    root: MemoryRoot,
    operation: (state: LockedMemory) => Promise<T>,
    options?: ProjectMemoryOperationOptions,
  ): Promise<T> {
    try {
      throwIfAborted(options?.signal);
      await checkLockPath(root);
      return await withFileLock(root.lockPath, async () => {
        // FIFO 等待期间允许取消；获得锁后必须先检查，不能补写一次“已取消”的请求。
        throwIfAborted(options?.signal);
        await assertMemoryRoot(root);
        const store = new MemoryStore(root);
        await store.initialize();
        const journal = new MemoryJournal(store);
        const changes = await journal.recover(options);
        throwIfAborted(options?.signal);
        return operation({ store, journal, changes });
      });
    } catch (error) {
      throw toFileSystemError(error, root.rootDir);
    }
  }

  readonly maintain: NonNullable<ProjectMemoryPort["maintain"]> = async (input, options) => {
    const root = this.registry.get(input.rootDir);
    await this.locked(
      root,
      ({ journal, changes }) => maintainLockedMemory(root, journal, changes, input, options),
      options,
    );
    await this.notifyMutated(join(root.rootDir, input.fileName));
  };

  async guardOrdinaryMutation(path: string, action: "remove" | "mkdir"): Promise<void> {
    return guardOrdinaryMemoryMutation(this.registry, path, action);
  }

  async write(
    request: FileSystemWriteTextRequest,
    options?: FileSystemOperationOptions,
  ): Promise<FileSystemWriteTextResult | undefined> {
    try {
      const root = await this.registry.route(request.path);
      if (!root || !/\.md$/iu.test(request.path)) return undefined;
      const fileName = memoryRelativePath(root, request.path);
      if (
        (request.expectedMissing && request.expectedRevision) ||
        (!request.expectedMissing && !FULL_HASH.test(request.expectedRevision?.hash ?? ""))
      ) {
        throw memoryError(
          "stale_write",
          request.path,
          "Managed Markdown requires expectedMissing or a full raw-byte SHA256 revision",
        );
      }
      const content = encodeTextContent({
        content: applyRequestedLineEndings(request.content, request.lineEndings),
        encoding: request.encoding,
        path: request.path,
      });
      return await this.locked(
        root,
        async ({ store, journal, changes }) => {
          let mtimeMs: number | undefined;
          const change = await journal.commit(
            {
              fileName,
              content,
              expectedHash: request.expectedMissing ? null : request.expectedRevision!.hash!,
              createParents: request.createParents,
              onStaged: (mtime) => {
                mtimeMs = mtime;
              },
            },
            changes,
            {
              signal: options?.signal ?? options?.context?.abortSignal,
              trace: request.trace ?? options?.context?.trace,
            },
          );
          // 原因：readTextFile 已统一采用 nodeFileRevision；提交后最佳努力读取最终 inode 元数据对齐版本 ID，
          // 若 stat 异常则降级复用临时句柄 mtime，绝不把已落盘提交误报为失败。
          const publishedInfo = await stat(join(store.root.rootDir, fileName)).catch(
            () => undefined,
          );
          return {
            path: request.path,
            bytesWritten: content.length,
            revision: publishedInfo
              ? { ...nodeFileRevision(publishedInfo), hash: change.afterHash }
              : {
                  id:
                    mtimeMs === undefined ? change.afterHash : revisionId(mtimeMs, content.length),
                  mtimeMs,
                  hash: change.afterHash,
                  sizeBytes: content.length,
                },
          };
        },
        {
          signal: options?.signal ?? options?.context?.abortSignal,
          trace: request.trace ?? options?.context?.trace,
        },
      );
    } catch (error) {
      throw toFileSystemError(error, request.path);
    }
  }

  async inspectCapacity(
    rootDir: string,
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryPort["inspectCapacity"]> {
    return this.locked(
      this.registry.get(rootDir),
      async ({ store, changes }) => store.inspectCapacity(changes),
      options,
    );
  }

  async listChanges(
    rootDir: string,
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryChange[]> {
    return this.locked(this.registry.get(rootDir), async ({ changes }) => changes, options);
  }

  async previewUndo(
    input: Parameters<ProjectMemoryPort["previewUndo"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): ReturnType<ProjectMemoryPort["previewUndo"]> {
    return previewProjectMemoryUndo(
      input,
      (operation) => this.locked(this.registry.get(input.rootDir), operation, options),
      options,
    );
  }

  async undoChange(
    input: Parameters<ProjectMemoryPort["undoChange"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryChange> {
    const { committed, mutatedPath } = await this.locked(
      this.registry.get(input.rootDir),
      async ({ store, journal, changes }) => {
        const { change, before } = await journal.replaceForUndo(input.changeId, changes);
        if (
          input.expectedHash !== change.afterHash ||
          input.expectedBeforeHash !== change.beforeHash
        ) {
          throw memoryError(
            "stale_write",
            input.changeId,
            "Project Memory undo no longer matches the approved hashes",
          );
        }
        const committedChange = await journal.commit(
          {
            fileName: change.fileName,
            content: before,
            expectedHash: input.expectedHash,
            undoOf: change.id,
          },
          changes,
          options,
        );
        return {
          committed: committedChange,
          mutatedPath: join(store.root.rootDir, committedChange.fileName),
        };
      },
      options,
    );
    await this.notifyMutated(mutatedPath);
    return committed;
  }

  async saveReview(
    input: Parameters<ProjectMemoryPort["saveReview"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryReview> {
    return this.locked(
      this.registry.get(input.rootDir),
      ({ store }) => saveLockedMemoryReview(store, input, options),
      options,
    );
  }

  async readReview(
    input: Parameters<ProjectMemoryPort["readReview"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryReview> {
    return this.locked(
      this.registry.get(input.rootDir),
      async ({ store, changes }) =>
        projectReview(await store.readReview(input.proposalId), changes),
      options,
    );
  }

  async listReviews(
    rootDir: string,
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryReview[]> {
    return this.locked(
      this.registry.get(rootDir),
      async ({ store, changes }) =>
        (await store.listReviews()).map((review) => projectReview(review, changes)),
      options,
    );
  }

  async applyReview(
    input: Parameters<ProjectMemoryPort["applyReview"]>[0],
    options?: ProjectMemoryOperationOptions,
  ): Promise<ProjectMemoryChange> {
    const { committed, mutatedPath } = await this.locked(
      this.registry.get(input.rootDir),
      (state) => applyLockedMemoryReview(state, this.learning, input, options),
      options,
    );
    if (mutatedPath) {
      await this.notifyMutated(mutatedPath);
    }
    return committed;
  }
}
