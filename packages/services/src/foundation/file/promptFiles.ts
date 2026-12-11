import { createRuleBatchStore } from "./ruleBatchStore.js";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { Emitter } from "@lcode/rpc";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  promptLibraryChangeSchema,
  promptLibrarySchema,
  type PromptLibraryChange,
} from "@lcode/shared";
import {
  createInstructionFileOperations,
  createDirectoryRuleSuggestions,
  acquireFileLock,
} from "@lcode/shared/node";

import { atomicWriteText } from "#src/foundation/fs/atomicFileUtils.js";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const MAX_LIBRARY_BYTES = 4 * 1024 * 1024;
const log = createServiceLogger("prompt-files");

async function readOptional(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function locked<T>(path: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const release = await acquireFileLock(path, [25, 50, 100, 200], 100, 8000);
  try {
    return await operation();
  } finally {
    await release();
  }
}

export function createPromptFileOperations(libraryPath: string) {
  const suggestions = createDirectoryRuleSuggestions(libraryPath);
  const directory = dirname(libraryPath);
  const file = basename(libraryPath);
  let watcher: ReturnType<typeof watch> | undefined;
  let watching: Promise<void> | undefined;
  const reportWatchFailure = (error: NodeJS.ErrnoException) => {
    log.warn(undefined, "Prompt library watcher unavailable", error.code);
  };
  const changes = new Emitter<void>({
    onWillAddFirstListener() {
      const starting = mkdir(directory, { recursive: true })
        .then(() => {
          if (watching !== starting) return;
          // 原子保存替换文件本身。监听父目录才能继续观察其他 Host 的后续提交。
          const activeWatcher = watch(directory, { persistent: false }, (_event, name) => {
            if (name === file || name === null) changes.fire();
          });
          watcher = activeWatcher;
          activeWatcher.on("error", (error: NodeJS.ErrnoException) => {
            if (watcher !== activeWatcher) return;
            activeWatcher.close();
            watcher = undefined;
            reportWatchFailure(error);
          });
        })
        .catch(reportWatchFailure);
      watching = starting;
    },
    onDidRemoveLastListener() {
      watching = undefined;
      watcher?.close();
      watcher = undefined;
    },
  });
  const readPromptLibrary = async () => {
    const bytes = await readOptional(libraryPath);
    return bytes
      ? promptLibrarySchema.parse(JSON.parse(bytes.toString("utf8")))
      : emptyPromptLibrary();
  };
  return {
    ...createRuleBatchStore(libraryPath),
    ...createInstructionFileOperations(libraryPath, (path, content, options) =>
      atomicWriteText(path, content, { ...options, useFileLock: false }),
    ),
    readRuleSuggestions: suggestions.read,
    changeRuleSuggestions: suggestions.change,
    onDidChangePromptLibrary: changes.event,
    async readPromptLibrary() {
      // 首次读取与订阅之间不能留下空隙，否则另一个窗口的保存可能落在监听开启之前。
      await watching;
      return readPromptLibrary();
    },
    async changePromptLibrary(input: { expectedRevision: number; change: PromptLibraryChange }) {
      const change = promptLibraryChangeSchema.parse(input.change);
      return locked(libraryPath, async () => {
        const library = await readPromptLibrary();
        if (library.revision !== input.expectedRevision) {
          throw new Error("Prompt library changed. Reload it before saving.");
        }
        const updated = applyPromptLibraryChange(library, change, randomUUID());
        const encoded = JSON.stringify(updated);
        if (Buffer.byteLength(encoded) > MAX_LIBRARY_BYTES) {
          throw new Error("Prompt library exceeds the supported storage size");
        }
        await atomicWriteText(libraryPath, encoded, { useFileLock: false });
        return updated;
      });
    },
  };
}
