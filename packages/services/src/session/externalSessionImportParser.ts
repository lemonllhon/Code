import type { LCodePersistedMessage } from "@lcode/shared";
import type { ImportedSessionSource } from "./sessionImportTypes.js";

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
  const workspacePath = text(payload.cwd);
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

function codexMessages(records: readonly unknown[], fallbackTime: number): LCodePersistedMessage[] {
  const messages: Array<{ event: boolean; message: LCodePersistedMessage }> = [];
  for (const item of records) {
    const entry = record(item);
    const payload = record(entry.payload);
    let role: "user" | "assistant";
    let content = "";
    if (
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

function chatGPTMessages(
  conversation: RecordValue,
  fallback: number,
): LCodePersistedMessage[] | null {
  const mapping = record(conversation.mapping);
  let current = text(conversation.current_node);
  if (!current) return null;
  const visited = new Set<string>();
  const branch: RecordValue[] = [];
  while (current) {
    if (visited.has(current) || !Object.hasOwn(mapping, current)) return null;
    visited.add(current);
    const entry = record(mapping[current]);
    branch.push(record(entry.message));
    if (entry.parent !== null && typeof entry.parent !== "string") return null;
    current = text(entry.parent);
  }
  return branch.reverse().flatMap((message): LCodePersistedMessage[] => {
    const role = record(message.author).role;
    const metadata = record(message.metadata);
    if (
      (role !== "user" && role !== "assistant") ||
      metadata.is_visually_hidden_from_conversation === true ||
      message.channel === "analysis" ||
      (message.recipient !== undefined && message.recipient !== "all")
    )
      return [];
    const content = record(message.content);
    if (content.content_type !== "text" && content.content_type !== "multimodal_text") return [];
    const body = (Array.isArray(content.parts) ? content.parts : [])
      .filter((part) => typeof part === "string")
      .join("\n")
      .trim();
    return body ? [{ role, content: body, timestamp: time(message.create_time, fallback) }] : [];
  });
}

export function parseChatGPTExport(json: string, workspacePath: string): ImportedSessionSource[] {
  let input: unknown;
  try {
    input = JSON.parse(json.replace(/^\uFEFF/u, ""));
  } catch {
    throw new Error("Invalid ChatGPT conversations JSON");
  }
  if (!Array.isArray(input)) throw new Error("Expected a ChatGPT conversations JSON array");
  const sources = new Map<string, ImportedSessionSource>();
  for (const item of input) {
    const conversation = record(item);
    const sessionId = text(conversation.id) || text(conversation.conversation_id);
    if (!sessionId || !Object.keys(record(conversation.mapping)).length) continue;
    const createdAt = time(conversation.create_time, 0);
    const messages = chatGPTMessages(conversation, createdAt);
    if (!messages?.length) continue;
    sources.set(sessionId, {
      provider: "chatgpt",
      sessionId,
      workspacePath,
      sourcePath: "conversations.json",
      migrationSource: "chatgpt",
      title: text(conversation.title) || messages[0]!.content.slice(0, 100),
      createdAt: createdAt || messages[0]!.timestamp,
      updatedAt: time(conversation.update_time, messages.at(-1)!.timestamp),
      messages,
    });
  }
  if (input.length > 0 && !input.some((item) => Object.keys(record(record(item).mapping)).length)) {
    throw new Error("No ChatGPT conversation mapping found");
  }
  return [...sources.values()];
}
