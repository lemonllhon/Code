import { createHash } from "node:crypto";
import type { ModelInputMessage, RuntimeMessageEntry } from "../../agent/message-history.js";
import { invalidateRuntimeTokenUsage } from "../../agent/message-history.js";

export function renderUnavailableArchive(content: string): string {
  // 引用首行由折叠器生成。路由禁用工具时，模型只能使用下面的有界预览。
  const preview = content.slice(content.indexOf("\n") + 1);
  const body = preview.startsWith("Partial historical preview")
    ? preview.slice(preview.indexOf(": ") + 2)
    : "";
  const heading = "Historical tool result temporarily unavailable in full for this request.";
  if (body) return `${heading}\nPartial historical preview: ${body}`;
  return preview.startsWith("Exact duplicate of archived call ")
    ? `${heading}\n${preview}`
    : heading;
}

/** Verify usage against the exact archive presentation in the provider projection. */
export function createArchiveUsageProjection() {
  let hash: ReturnType<typeof createHash> | undefined;
  let signature: string | undefined;
  const currentSignature = () => (signature ??= hash?.copy().digest("hex"));
  return {
    currentSignature,
    sourceEntry(entry: RuntimeMessageEntry | undefined, message: ModelInputMessage | undefined) {
      if (!entry || entry.kind === "attachment") return entry;
      if (entry.archivedToolResultHash) {
        hash ??= createHash("sha256");
        // 只累计有界归档表示，无需哈希长原文或无归档的普通轮次。
        hash.update(
          JSON.stringify([
            entry.message.toolCallId,
            entry.archivedToolResultHash,
            message?.content,
          ]),
        );
        signature = undefined;
      }
      if (entry.message.role !== "assistant" || !entry.tokens || !entry.archiveUsageSignature)
        return entry;
      return entry.archiveUsageSignature === currentSignature()
        ? entry
        : { ...entry, tokens: invalidateRuntimeTokenUsage(entry.tokens) };
    },
  };
}

export function replaceArchiveEntries(
  entries: readonly RuntimeMessageEntry[],
  replacements: ReadonlyMap<number, RuntimeMessageEntry>,
  replay = false,
): readonly RuntimeMessageEntry[] {
  if (!replacements.size) return entries;
  let changedPrefix = false;
  return entries.map((entry, index) => {
    const replacement = replacements.get(index);
    if (replacement) {
      changedPrefix = true;
      return replacement;
    }
    if (
      changedPrefix &&
      entry.kind !== "attachment" &&
      entry.message.role === "assistant" &&
      entry.tokens &&
      (!replay || !entry.archiveUsageSignature)
    ) {
      // 冷恢复保留带指纹的基准供投影验证，旧记录及在线替换按前缀变化撤销。
      return { ...entry, tokens: invalidateRuntimeTokenUsage(entry.tokens) };
    }
    return entry;
  });
}
