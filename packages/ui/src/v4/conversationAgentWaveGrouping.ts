import type { SubagentRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";

export interface ConversationAgentToolCallItem {
  kind: "agentToolCall";
  key: string;
  row: ToolCallRow;
  subagentRow: SubagentRow;
}

export interface ConversationAgentWaveGroupItem {
  kind: "agentWaveGroup";
  key: string;
  rowId: number;
  waveId: string;
  items: ConversationAgentToolCallItem[];
}

function resolveAgentWaveKey(item: ConversationAgentToolCallItem): string | undefined {
  // 优先采用后端铸造的 SubagentRow.waveId；旧历史快照无该字段时回退同模型 response 的 assistantResponseId。
  const explicitWaveId = item.subagentRow.waveId?.trim();
  if (explicitWaveId) return explicitWaveId;
  const responseId = item.row.assistantResponseId?.trim();
  return responseId ? `resp:${responseId}` : undefined;
}

/**
 * 将连续且共享同一并发波次键的 ≥2 个 agentToolCall 项归并为单条 agentWaveGroup。
 * - 单个子代理维持原 agentToolCall，不增加额外视觉层级；
 * - 波次 key 锚定稳定 waveId，确保兄弟子代理流式到达时不重置折叠态。
 */
export function groupConsecutiveAgentWaves<T extends { kind: string }>(
  items: readonly (T | ConversationAgentToolCallItem)[],
): (T | ConversationAgentToolCallItem | ConversationAgentWaveGroupItem)[] {
  const result: (T | ConversationAgentToolCallItem | ConversationAgentWaveGroupItem)[] = [];
  let index = 0;

  while (index < items.length) {
    const current = items[index]!;
    if (current.kind !== "agentToolCall") {
      result.push(current as T);
      index += 1;
      continue;
    }

    const first = current as ConversationAgentToolCallItem;
    const waveKey = resolveAgentWaveKey(first);
    if (!waveKey) {
      result.push(first);
      index += 1;
      continue;
    }

    const group: ConversationAgentToolCallItem[] = [first];
    index += 1;
    while (index < items.length) {
      const next = items[index]!;
      if (next.kind !== "agentToolCall") break;
      const candidate = next as ConversationAgentToolCallItem;
      if (resolveAgentWaveKey(candidate) !== waveKey) break;
      group.push(candidate);
      index += 1;
    }

    if (group.length < 2) {
      result.push(first);
      continue;
    }

    result.push({
      kind: "agentWaveGroup",
      key: `agentWave:${waveKey}`,
      rowId: first.row.rowId,
      waveId: waveKey,
      items: group,
    });
  }

  return result;
}
