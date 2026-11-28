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
export function createArchiveUsageProjection(prefixKey?: string, userContext?: string) {
  // 版本标识来自当前物理请求，指令替换或撤销会使旧 usage 失效。
  let hash = prefixKey ? createHash("sha256").update(prefixKey) : undefined;
  // 同一模型绑定下个人规则和索引也会变化。仅对已交付的有界正文绑定 usage。
  if (userContext) {
    hash ??= createHash("sha256");
    hash.update("\0request_user_context\0").update(userContext);
  }
  let signature: string | undefined;
  const currentSignature = () => (signature ??= hash?.copy().digest("hex"));
  return {
    currentSignature,
    sourceEntry(entry: RuntimeMessageEntry | undefined, message: ModelInputMessage | undefined) {
      if (!entry || entry.kind === "attachment") return entry;
      const archiveHash = entry.archivedToolResultHash ?? entry.restoredArchivedToolResultHash;
      if (archiveHash) {
        hash ??= createHash("sha256");
        // 原文使用核对过的身份和空表示位，引用与预览继续使用已有指纹格式。
        hash.update(
          JSON.stringify([
            entry.message.toolCallId,
            archiveHash,
            entry.archivedToolResultHash ? message?.content : null,
          ]),
        );
        signature = undefined;
      }
      if (
        entry.message.role !== "assistant" ||
        !entry.tokens ||
        (!entry.archiveUsageSignature && !prefixKey && !userContext)
      )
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
