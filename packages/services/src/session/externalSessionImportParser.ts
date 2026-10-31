import type { LCodePersistedMessage } from "@lcode/shared";
import type { ImportedSessionSource } from "./sessionImportTypes.js";
import { normalizeCodexPath } from "./codexSessionMetadata.js";

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function time(value: unknown, fallback: number): number {
  const parsed =
    typeof value === "number"
      ? value < 1e12
        ? value * 1000
        : value
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export function readCodexSessionMeta(records: readonly unknown[]) {
  const line = records.map(record).find((r) => r.type === "session_meta");
  const payload = record(line?.payload);
  const sessionId = text(payload.id) || text(payload.session_id);
  const workspacePath = normalizeCodexPath(text(payload.cwd));
  const source = payload.source;
  if (
    !sessionId ||
    !workspacePath ||
    record(source).subagent !== undefined ||
    (typeof source === "string" && source.startsWith("subagent"))
  )
    return null;
  return { sessionId, workspacePath, createdAt: time(payload.timestamp ?? line?.timestamp, 0) };
}

function visibleCodexItem(value: unknown): { role: "user" | "assistant"; content: string } | null {
  const item = record(value);
  const role = ["userMessage", "UserMessage"].includes(String(item.type))
    ? "user"
    : ["agentMessage", "AgentMessage"].includes(String(item.type))
      ? "assistant"
      : null;
  if (!role || item.phase === "analysis") return null;
  const content =
    text(item.text) ||
    (Array.isArray(item.content) ? item.content : [])
      .map(record)
      .filter((part) => part.type === "text" || part.type === "Text")
      .map((part) => text(part.text))
      .filter(Boolean)
      .join("\n");
  return content ? { role, content } : null;
}

export function parseCodexHistoryItems(
  items: readonly { json: string; timestamp: number }[],
): LCodePersistedMessage[] {
  const messages = items.flatMap((item) => {
    const message = visibleCodexItem(JSON.parse(item.json));
    return message ? [{ ...message, timestamp: item.timestamp }] : [];
  });
  if (!messages.length) throw new Error("Session contains no visible messages");
  return messages;
}

function codexMessages(records: readonly unknown[], fallbackTime: number): LCodePersistedMessage[] {
  const messages: Array<{ event: boolean; message: LCodePersistedMessage }> = [];
  for (const item of records) {
    const entry = record(item);
    const payload = record(entry.payload);
    let role: "user" | "assistant";
    let content = "";
    if (entry.type === "event_msg" && payload.type === "item_completed") {
      const item = visibleCodexItem(payload.item);
      if (!item) continue;
      role = item.role;
      content = item.content;
    } else if (
      entry.type === "event_msg" &&
      ["user_message", "agent_message"].includes(String(payload.type))
    ) {
      role = payload.type === "user_message" ? "user" : "assistant";
      content = text(payload.message);
    } else if (
      entry.type === "response_item" &&
      payload.type === "message" &&
      (payload.role === "user" || payload.role === "assistant")
    ) {
      role = payload.role;
      content = (Array.isArray(payload.content) ? payload.content : [])
        .map(record)
        .filter((part) => part.type === "input_text" || part.type === "output_text")
        .map((part) => text(part.text))
        .filter(Boolean)
        .join("\n");
      // 旧 rollout 将环境与 AGENTS 指令记为 user；它们不是用户的真实提问。
      if (
        role === "user" &&
        /^(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>)/u.test(
          content,
        )
      )
        continue;
      if (payload.channel === "analysis") continue;
    } else continue;
    if (!content) continue;
    const message = { role, content, timestamp: time(entry.timestamp, fallbackTime) };
    messages.push({ event: entry.type === "event_msg", message });
  }
  // 同一轮同时写入模型日志和显示事件；每个角色采用一条来源，避免历史气泡翻倍。
  const eventRoles = new Set(
    messages.filter((item) => item.event).map((item) => item.message.role),
  );
  return messages
    .filter((item) => item.event || !eventRoles.has(item.message.role))
    .map((item) => item.message);
}

export function parseCodexSession(
  records: readonly unknown[],
  sourcePath: string,
  updatedAt: number,
): ImportedSessionSource {
  const meta = readCodexSessionMeta(records);
  if (!meta) throw new Error("Invalid Codex session metadata");
  const messages = codexMessages(records, meta.createdAt || updatedAt);
  if (!messages.length) throw new Error("Session contains no visible messages");
  return {
    ...meta,
    provider: "codex",
    sourcePath,
    migrationSource: "codex",
    createdAt: meta.createdAt || messages[0]!.timestamp,
    updatedAt: messages.reduce((latest, message) => Math.max(latest, message.timestamp), updatedAt),
    title: messages.find((m) => m.role === "user")?.content.slice(0, 100),
    messages,
  };
}

export function readCodexSessionPreviewTitle(records: readonly unknown[]): string | undefined {
  return codexMessages(records, 0)
    .find((message) => message.role === "user")
    ?.content.slice(0, 100);
}
