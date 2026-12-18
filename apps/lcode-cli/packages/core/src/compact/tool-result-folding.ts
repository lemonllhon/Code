import { MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS } from "@lcode/contracts";
import { archivedToolResultReference, toolResultContentHash } from "./tool-result-reference.js";
import { structuralSize } from "../context/structural-size.js";
import type { LocalMicrocompactMessage } from "./microcompact.js";
import { toolResultFacts } from "./tool-result-facts.js";
import { squeezeLargeTablesAndRepetitiveBlocks } from "./block-squeeze.js";
import { isPersistedOutputContent } from "../tool/result-persistence-format.js";
import { estimateMessageTokens } from "./manual.js";

const MAX_JSON_CHARACTERS = 262_144;
const MAX_PREVIEW_CHARACTERS = 1_000;
const MAX_INDEX_ENTRIES = 2_048;
const MAX_INPUT_CHARACTERS = 16_384;
type IndexedCall = { input: unknown; name: string; epoch: number };
const READ_ONLY_TOOLS = new Set(["Read", "Outline", "Grep", "Glob", "WebFetch", "WebSearch"]);

function parseStructured(content: string): unknown {
  if (content.length > MAX_JSON_CHARACTERS || !/^\s*[[{]/u.test(content)) return undefined;
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

/** A labelled partial preview, never a replacement for the durable original or current file version. */
export function toolResultPreview(content: string, toolName?: string): string {
  const structured = parseStructured(content);
  let preview: string;
  const facts = toolResultFacts(content, structured, toolName);
  if (facts) {
    preview = facts;
  } else if (Array.isArray(structured)) {
    preview = `JSON array (${structured.length} items). First items: ${JSON.stringify(structured.slice(0, 2))}`;
  } else if (structured && typeof structured === "object") {
    preview = Object.entries(structured)
      .slice(0, 8)
      .map(
        ([key, value]) =>
          `${key}: ${Array.isArray(value) ? `array(${value.length})` : typeof value === "object" && value !== null ? "object" : JSON.stringify(value)}`,
      )
      .join("; ");
  } else {
    // 仅在 microcompact 折叠边界执行大表格与重复块结构化压缩，保护活跃前缀 KV-Cache。
    const squeezed =
      content.length <= MAX_JSON_CHARACTERS
        ? squeezeLargeTablesAndRepetitiveBlocks(content)
        : content;
    // Bounded slices avoid splitting an arbitrarily large log into an array of all its lines.
    preview =
      squeezed.length <= MAX_PREVIEW_CHARACTERS
        ? squeezed
        : `${squeezed.slice(0, 600)}\n[…]\n${squeezed.slice(-300)}`;
  }
  // 原因：V8 的 slice/rope 可能持有巨大原文；复制有界预览，清理后才能释放原字符串。
  const ownedPreview = Buffer.from(preview.slice(0, MAX_PREVIEW_CHARACTERS), "utf16le").toString(
    "utf16le",
  );
  return `Partial historical preview (retrieve the original for omitted details): ${ownedPreview}`;
}

/** Request-local, bounded index. Without an explicit output version no semantic dedup is attempted. */
export function createArchivedToolResultFolder(
  sessionId: string,
  messages: readonly LocalMicrocompactMessage[],
  protectedCalls?: ReadonlySet<string>,
) {
  return createArchivedToolResultIndex(messages)(sessionId, protectedCalls);
}

export function createArchivedToolResultIndex(messages: readonly LocalMicrocompactMessage[]) {
  let epoch = 0;
  const calls = new Map<string, IndexedCall>();
  const resultCalls = new Map<LocalMicrocompactMessage, IndexedCall>();
  const resultIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  for (const message of messages) {
    if (message.role === "tool" && message.toolCallId) {
      if (resultIds.has(message.toolCallId)) ambiguousIds.add(message.toolCallId);
      resultIds.add(message.toolCallId);
      const call = calls.get(message.toolCallId);
      if (call && resultCalls.size < MAX_INDEX_ENTRIES) resultCalls.set(message, call);
    }
    if (message.role === "user" || message.isError) epoch++;
    if (message.role !== "assistant") continue;
    if (message.toolCalls?.some((call) => !READ_ONLY_TOOLS.has(call.name))) epoch++;
    for (const call of message.toolCalls ?? []) {
      if (calls.size >= MAX_INDEX_ENTRIES && !calls.has(call.id)) continue;
      calls.set(call.id, { input: call.input, name: call.name, epoch });
    }
  }
  return (sessionId: string, protectedCalls?: ReadonlySet<string>, matchedReplay = false) => {
    const exact = new Map<string, string>();
    return (message: Readonly<LocalMicrocompactMessage>): string | undefined => {
      if (
        message.isError ||
        typeof message.content !== "string" ||
        !message.toolCallId ||
        !message.toolName
      )
        return undefined;
      // artifact 输出已压成可定位的预览。再折叠一层只会遮住真正原文的入口。
      if (
        message.toolCallId.length > MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS ||
        protectedCalls?.has(message.toolCallId) ||
        (!matchedReplay && ambiguousIds.has(message.toolCallId)) ||
        isPersistedOutputContent(message.content)
      )
        return undefined;
      const reference = archivedToolResultReference({
        sessionId,
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        content: message.content,
      });
      const call = resultCalls.get(message);
      const data = parseStructured(message.content);
      const version =
        data && !Array.isArray(data) && typeof data === "object"
          ? ((data as Record<string, unknown>).contentHash ??
            (data as Record<string, unknown>).version)
          : undefined;
      let key: string | undefined;
      if (
        call &&
        call.name === message.toolName &&
        READ_ONLY_TOOLS.has(call.name) &&
        (typeof version === "string" || typeof version === "number")
      ) {
        const size = structuralSize(call.input);
        if (!size.truncated && size.characters <= MAX_INPUT_CHARACTERS) {
          // Tool inputs are validated JSON. The complete input includes path, member selector and ranges;
          // order differences conservatively miss a duplicate, never merge different scopes.
          key = `${call.epoch}:${call.name}:${JSON.stringify(call.input)}:${String(version)}:${toolResultContentHash(message.content)}`;
        }
      }
      const duplicate = key ? exact.get(key) : undefined;
      const content = `${reference}\n${duplicate ? `Exact duplicate of archived call ${duplicate} in the same input/version scope.` : toolResultPreview(message.content, message.toolName)}`;
      if (estimateMessageTokens([{ ...message, content }]) >= estimateMessageTokens([message]))
        return undefined;
      // 只登记真正缩短的结果，恢复同一批边界时才能重建相同的引用关系。
      if (key && !duplicate && exact.size < MAX_INDEX_ENTRIES) exact.set(key, message.toolCallId);
      return content;
    };
  };
}
