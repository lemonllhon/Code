import { join } from "node:path";
import type { FileSystemPort } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  createReadFileStateKey,
  normalizeReadFileStateMtimeMs,
} from "../../tool/read-file-state.js";
import { formatProjectMemoryIndexContent } from "../../memory/index-content.js";

const INDEX_READ_MAX_BYTES = 64 * 1024;
const PARTIAL_INDEX_NOTE =
  "\n\n> MEMORY.md was partially loaded. Keep this index short; use topic files for detail.";

export async function refreshProjectMemoryIndex(
  runtime: {
    memoryRoot?: string;
    memoryIndexContent?: string;
    fileSystemPort?: FileSystemPort;
  } & Partial<Pick<AgentRuntimeInternal, "readFileState" | "now">>,
  signal?: AbortSignal,
): Promise<void> {
  if (!runtime.memoryRoot || !runtime.fileSystemPort) return;
  signal?.throwIfAborted();
  let content: string | undefined;
  try {
    const read = await runtime.fileSystemPort.readTextFile(
      { path: join(runtime.memoryRoot, "MEMORY.md"), maxBytes: INDEX_READ_MAX_BYTES },
      { signal },
    );
    signal?.throwIfAborted();
    const partial = read.truncated || read.bytesRead < read.sizeBytes;
    const formatted = formatProjectMemoryIndexContent(read.content, partial);
    content = formatted ? formatted + (partial ? PARTIAL_INDEX_NOTE : "") : undefined;
    // 仅完整交付的索引可以提供写前依据；截取的正文不可登记为全文。
    if (
      content &&
      content === read.content &&
      !partial &&
      read.bytesRead === read.sizeBytes &&
      runtime.readFileState &&
      runtime.now
    ) {
      const path = join(runtime.memoryRoot, "MEMORY.md");
      runtime.readFileState.set(createReadFileStateKey(path, undefined, undefined), {
        path,
        content,
        isPartialView: false,
        limit: undefined,
        offset: undefined,
        mtimeMs: normalizeReadFileStateMtimeMs(read.revision?.mtimeMs),
        readAt: runtime.now(),
        revisionId: read.revision?.id,
        sizeBytes: read.sizeBytes,
      });
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    // 外部编辑/删除后的索引不可继续沿用初始化快照；topic召回仍独立处理失败。
    content = undefined;
  }
  runtime.memoryIndexContent = content;
}
