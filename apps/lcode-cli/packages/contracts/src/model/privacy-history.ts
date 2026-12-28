import type { ModelInputMessage } from "./message-content.js";

/** 只选择已完成的历史，不能把同轮插话或合成 user 当成下一轮。 */
export function selectPrivacyHistory(
  messages: readonly ModelInputMessage[],
  boundary: number | "before-preserved-turn" | undefined,
): ReadonlyMap<number, ModelInputMessage> {
  const history = new Map<number, ModelInputMessage>();
  if (boundary === undefined) return history;
  if (boundary !== "before-preserved-turn") {
    if (!Number.isInteger(boundary) || boundary <= 0 || boundary >= messages.length) return history;
    const input = messages[boundary]!;
    if (input.role !== "user" || input.toolCallId || input.toolName) return history;
  }
  const end = boundary === "before-preserved-turn" ? messages.length : boundary;

  // 调用 ID 在其他批次重复时归属不明。完整批次允许结果乱序，但不能跨越其他消息。
  const calls = new Map<string, number>();
  const results = new Map<string, number>();
  for (const [index, message] of messages.entries()) {
    for (const { id } of message.toolCalls ?? []) calls.set(id, calls.has(id) ? -1 : index);
    const id = message.toolCallId;
    if (id) results.set(id, results.has(id) ? -1 : index);
  }
  for (let index = 0; index < end; index++) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    const batch = message.toolCalls ?? [];
    const last = index + batch.length;
    if (last >= end) continue;
    const complete = batch.every(({ id, name }) => {
      if (!id.trim() || !name.trim() || calls.get(id) !== index) return false;
      const result = results.get(id);
      if (result === undefined || result <= index || result > last) return false;
      const reply = messages[result]!;
      return reply.role === "tool" && reply.toolName === name && !reply.toolCalls?.length;
    });
    if (complete) for (let i = index; i <= last; i++) history.set(i, messages[i]!);
  }
  return history;
}
