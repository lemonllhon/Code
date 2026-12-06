import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SubagentRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { buildAssistantWorkRenderItems } from "@/v4/conversationAssistantWorkItems.js";
import { ConversationAgentWaveGroup } from "@/v4/ConversationAgentWaveGroup.js";
import type { ConversationAgentWaveGroupItem } from "@/v4/conversationAgentWaveGrouping.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";

function makeAgentPair(input: {
  toolRowId: number;
  subagentRowId: number;
  toolCallId: string;
  childSessionId: string;
  description: string;
  status: SubagentRow["status"];
  waveId?: string;
  assistantResponseId?: string;
}): [ToolCallRow, SubagentRow] {
  const inputObj = { description: input.description, subagent_type: "Explore", prompt: "Inspect" };
  const toolRow: ToolCallRow = {
    rowId: input.toolRowId,
    turnId: "turn_1",
    createdAt: 1_700_000_000_000,
    createdAtSeq: input.toolRowId,
    kind: "toolCall",
    ...(input.assistantResponseId ? { assistantResponseId: input.assistantResponseId } : {}),
    toolCallId: input.toolCallId,
    toolName: "Agent",
    status: input.status === "running" ? "running" : "success",
    inputText: JSON.stringify(inputObj),
    input: inputObj,
  };
  const subagentRow: SubagentRow = {
    rowId: input.subagentRowId,
    turnId: "turn_1",
    createdAt: 1_700_000_000_001,
    createdAtSeq: input.subagentRowId,
    kind: "subagent",
    parentToolCallId: input.toolCallId,
    ...(input.waveId ? { waveId: input.waveId } : {}),
    subagentType: "Explore",
    status: input.status,
    summaryText: input.description,
    childSessionId: input.childSessionId,
  };
  return [toolRow, subagentRow];
}

test("buildAssistantWorkRenderItems groups >=2 same-wave subagents and leaves solo subagent ungrouped", () => {
  const [t1, s1] = makeAgentPair({
    toolRowId: 1,
    subagentRowId: 2,
    toolCallId: "tc_1",
    childSessionId: "child_1",
    description: "Inspect auth",
    status: "running",
    waveId: "wave:1",
  });
  const [t2, s2] = makeAgentPair({
    toolRowId: 3,
    subagentRowId: 4,
    toolCallId: "tc_2",
    childSessionId: "child_2",
    description: "Inspect storage",
    status: "success",
    waveId: "wave:1",
  });
  const [tSolo, sSolo] = makeAgentPair({
    toolRowId: 5,
    subagentRowId: 6,
    toolCallId: "tc_solo",
    childSessionId: "child_solo",
    description: "Follow-up check",
    status: "success",
    waveId: "wave:2",
  });

  const items = buildAssistantWorkRenderItems([t1, s1, t2, s2, tSolo, sSolo], {
    messageStreamShowReasoning: false,
  });

  assert.equal(items.length, 2);
  assert.equal(items[0]!.kind, "agentWaveGroup");
  if (items[0]!.kind === "agentWaveGroup") {
    assert.equal(items[0]!.key, "agentWave:wave:1");
    assert.equal(items[0]!.items.length, 2);
  }
  assert.equal(items[1]!.kind, "agentToolCall");
});

test("ConversationAgentWaveGroup renders WorkflowAgentPill members with DESIGN.md typography tokens", () => {
  const [t1, s1] = makeAgentPair({
    toolRowId: 10,
    subagentRowId: 11,
    toolCallId: "tc_a",
    childSessionId: "child_a",
    description: "Inspect protocol",
    status: "running",
    waveId: "wave:render",
  });
  const [t2, s2] = makeAgentPair({
    toolRowId: 12,
    subagentRowId: 13,
    toolCallId: "tc_b",
    childSessionId: "child_b",
    description: "Inspect UI",
    status: "success",
    waveId: "wave:render",
  });

  const waveItem: ConversationAgentWaveGroupItem = {
    kind: "agentWaveGroup",
    key: "agentWave:wave:render",
    rowId: 10,
    waveId: "wave:render",
    items: [
      { kind: "agentToolCall", key: "agent:10", row: t1, subagentRow: s1 },
      { kind: "agentToolCall", key: "agent:12", row: t2, subagentRow: s2 },
    ],
  };

  const context = {
    sessionId: "sess_parent",
    workspacePath: "/repo",
    theme: "zai-dark",
    onOpenSubagentSession: () => {},
  } as unknown as ConversationRowRenderContext;

  for (const locale of ["en-US", "zh-CN"] as const) {
    const html = renderToStaticMarkup(
      <LCodeIntlProvider initialLocale={locale}>
        <ConversationAgentWaveGroup context={context} item={waveItem} />
      </LCodeIntlProvider>,
    );
    assert.match(html, /data-agent-wave-id="wave:render"/);
    assert.match(html, /v4-subagent-open-side-pane-child_a/);
    assert.match(html, /v4-subagent-open-side-pane-child_b/);
    assert.match(html, /data-testid="workflow-pill-status"/);
    // DESIGN.md 强制要求应用 UI 使用 text-ui-* 而非 Tailwind 内置 text-xs/text-sm/text-base
    assert.doesNotMatch(html, /\btext-(?:xs|sm|base)\b/);
  }
});
