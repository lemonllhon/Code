import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SubagentRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { buildAssistantWorkRenderItems } from "./conversationAssistantWorkItems.js";
import { ConversationAgentToolCallRow } from "./ConversationAgentToolCallRow.js";
import {
  ConversationAgentWaveGroup,
  resolveEffectiveWaveMemberStatus,
} from "./ConversationAgentWaveGroup.js";
import type { ConversationAgentWaveGroupItem } from "./conversationAgentWaveGrouping.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";

function makeAgentPair(input: {
  toolRowId: number;
  subagentRowId: number;
  toolCallId: string;
  childSessionId: string;
  description: string;
  status: SubagentRow["status"];
  toolStatus?: ToolCallRow["status"];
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
    status: input.toolStatus ?? (input.status === "running" ? "running" : "success"),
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

test("only a live ordinary attempt on a controllable task card exposes stop", () => {
  const [tool, row] = makeAgentPair({
    toolRowId: 1,
    subagentRowId: 2,
    toolCallId: "call",
    childSessionId: "child",
    description: "Inspect issue",
    status: "running",
  });
  const live = { ...row, agentId: "agent", stopAttempt: "attempt" };
  const markup = (subagentRow: SubagentRow, canControl = true, parent = tool) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <LCodeIntlProvider initialLocale="en-US">
          <ConversationAgentToolCallRow
            context={
              {
                sessionId: "parent",
                workspacePath: "/repo",
                ...(canControl ? { onStopSubagentAttempt: async () => {} } : {}),
              } as ConversationRowRenderContext
            }
            item={{ kind: "agentToolCall", key: "call", row: parent, subagentRow }}
          />
        </LCodeIntlProvider>
      </TooltipProvider>,
    );
  const button = /data-testid="subagent-stop-agent"/;
  assert.match(markup(live), button);
  for (const hidden of [
    markup(live, false),
    markup(row),
    markup({ ...live, status: "success" }),
    markup({ ...live, agentId: undefined }),
    markup({ ...live, stopAttempt: undefined }),
    markup({ ...live, orchestration: { id: "assignment", agentId: "agent", attempt: "attempt" } }),
    markup(live, true, { ...tool, status: "cancelled" }),
  ])
    assert.doesNotMatch(hidden, button);
});

test("Agent failures show only localized reasons on solo, collapsed and expanded wave rows", () => {
  const privateDetail = "Upstream HTTP/2 stream failed; traceId=private-trace";
  const pair = makeAgentPair({
    toolRowId: 1,
    subagentRowId: 2,
    toolCallId: "tc",
    childSessionId: "child",
    description: "",
    status: "failed",
    toolStatus: "error",
    waveId: "parallel",
  });
  const [tool, child] = pair;
  tool.error = { code: "tool_execution_failed", message: "Turn execution failed" };
  tool.output = {
    text: JSON.stringify({ code: "upstream_http2_stream_error", message: privateDetail }),
  };
  child.summaryText = privateDetail;
  const second = makeAgentPair({
    toolRowId: 3,
    subagentRowId: 4,
    toolCallId: "tc2",
    childSessionId: "child2",
    description: "Successful sibling",
    status: "success",
    waveId: "parallel",
  });
  const context = { sessionId: "parent", workspacePath: "/repo" } as ConversationRowRenderContext;
  for (const [locale, expected, generic, stopped] of [
    ["zh-CN", "模型连接中断", "执行失败", "已停止"],
    ["en-US", "Model connection interrupted", "Failed", "Stopped"],
  ] as const) {
    const render = (rows: (SubagentRow | ToolCallRow)[], expanded = false) => {
      const [item] = buildAssistantWorkRenderItems(rows, { messageStreamShowReasoning: false });
      assert.ok(item?.kind === "agentToolCall" || item?.kind === "agentWaveGroup");
      return renderToStaticMarkup(
        <TooltipProvider>
          <LCodeIntlProvider initialLocale={locale}>
            {item.kind === "agentToolCall" ? (
              <ConversationAgentToolCallRow item={item} context={context} />
            ) : (
              <ConversationAgentWaveGroup
                item={item}
                context={context}
                defaultExpanded={expanded}
              />
            )}
          </LCodeIntlProvider>
        </TooltipProvider>,
      );
    };
    for (const markup of [
      render(pair),
      render([...pair, ...second]),
      render([...pair, ...second], true),
    ]) {
      assert.ok(markup.includes(`>${expected}<`), locale);
      assert.doesNotMatch(markup, /private-trace|Upstream HTTP|upstream_http2_stream_error/);
    }
    for (const summaryText of ["network_error", "Upstream HTTP/2 stream failed"]) {
      const historical = render([
        { ...tool, status: "success", output: undefined },
        { ...child, summaryText },
      ]);
      assert.ok(historical.includes(`>${expected}<`));
      assert.doesNotMatch(historical, /Upstream HTTP|network_error/);
    }
    const unknown = render([
      { ...tool, output: { text: JSON.stringify({ message: privateDetail + " unknown" }) } },
      { ...child, summaryText: "Turn execution failed" },
    ]);
    assert.ok(unknown.includes(`>${generic}<`));
    assert.doesNotMatch(unknown, /private-trace|Upstream HTTP/);
    const cancelled = render([tool, { ...child, status: "cancelled" }]);
    assert.ok(cancelled.includes(`>${stopped}<`));
    assert.doesNotMatch(cancelled, /private-trace|Upstream HTTP/);
    assert.ok(!cancelled.includes(`>${expected}<`));
  }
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
    assert.match(html, /class="[^"]*\bwf-motion\b/);
    assert.match(html, /data-conversation-selectable="true"/);
    assert.match(html, /data-agent-wave-id="wave:render"/);
    assert.match(html, /v4-subagent-open-side-pane-child_a/);
    assert.match(html, /v4-subagent-open-side-pane-child_b/);
    assert.match(html, /data-testid="workflow-pill-status"/);
    // DESIGN.md 强制要求应用 UI 使用 text-ui-* 而非 Tailwind 内置 text-xs/text-sm/text-base
    assert.doesNotMatch(html, /\btext-(?:xs|sm|base)\b/);
  }
});

test("expanded ConversationAgentWaveGroup keeps data-row-id and side-pane testIds unique", () => {
  const [t1, s1] = makeAgentPair({
    toolRowId: 20,
    subagentRowId: 21,
    toolCallId: "tc_exp_a",
    childSessionId: "child_exp_a",
    description: "Inspect protocol",
    status: "success",
    waveId: "wave:expanded",
  });
  const [t2, s2] = makeAgentPair({
    toolRowId: 22,
    subagentRowId: 23,
    toolCallId: "tc_exp_b",
    childSessionId: "child_exp_b",
    description: "Inspect renderer",
    status: "success",
    waveId: "wave:expanded",
  });

  const waveItem: ConversationAgentWaveGroupItem = {
    kind: "agentWaveGroup",
    key: "agentWave:wave:expanded",
    rowId: 20,
    waveId: "wave:expanded",
    items: [
      { kind: "agentToolCall", key: "agent:20", row: t1, subagentRow: s1 },
      { kind: "agentToolCall", key: "agent:22", row: t2, subagentRow: s2 },
    ],
  };

  const context = {
    sessionId: "sess_parent",
    workspacePath: "/repo",
    theme: "zai-dark",
    onOpenSubagentSession: () => {},
  } as unknown as ConversationRowRenderContext;

  const html = renderToStaticMarkup(
    <TooltipProvider>
      <LCodeIntlProvider initialLocale="zh-CN">
        <ConversationAgentWaveGroup context={context} defaultExpanded item={waveItem} />
      </LCodeIntlProvider>
    </TooltipProvider>,
  );

  assert.equal((html.match(/data-row-id="20"/g) ?? []).length, 1);
  assert.equal((html.match(/data-testid="v4-row-20"/g) ?? []).length, 1);
  assert.equal((html.match(/data-row-id="22"/g) ?? []).length, 0);
  assert.match(html, /data-wave-member-row-id="20"/);
  assert.match(html, /data-wave-member-row-id="22"/);
  assert.equal(
    (html.match(/data-testid="v4-subagent-open-side-pane-child_exp_a"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/data-testid="v4-subagent-open-side-pane-child_exp_a-detail"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/data-testid="v4-subagent-open-side-pane-child_exp_b"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/data-testid="v4-subagent-open-side-pane-child_exp_b-detail"/g) ?? []).length,
    1,
  );
  assert.doesNotMatch(html, /\btext-(?:xs|sm|base)\b/);
});

test("resolveEffectiveWaveMemberStatus converges errored/cancelled parent tools while preserving backgrounded running state", () => {
  const [tBg, sBg] = makeAgentPair({
    toolRowId: 30,
    subagentRowId: 31,
    toolCallId: "tc_bg",
    childSessionId: "child_bg",
    description: "Background inspect",
    status: "running",
    toolStatus: "success",
    waveId: "wave:status",
  });
  const [tErr, sErr] = makeAgentPair({
    toolRowId: 32,
    subagentRowId: 33,
    toolCallId: "tc_err",
    childSessionId: "child_err",
    description: "Errored inspect",
    status: "running",
    toolStatus: "error",
    waveId: "wave:status",
  });
  const [tCancel, sCancel] = makeAgentPair({
    toolRowId: 34,
    subagentRowId: 35,
    toolCallId: "tc_cancel",
    childSessionId: "child_cancel",
    description: "Cancelled inspect",
    status: "running",
    toolStatus: "cancelled",
    waveId: "wave:status",
  });

  const bgMember = { kind: "agentToolCall" as const, key: "agent:30", row: tBg, subagentRow: sBg };
  const errMember = {
    kind: "agentToolCall" as const,
    key: "agent:32",
    row: tErr,
    subagentRow: sErr,
  };
  const cancelMember = {
    kind: "agentToolCall" as const,
    key: "agent:34",
    row: tCancel,
    subagentRow: sCancel,
  };

  assert.equal(resolveEffectiveWaveMemberStatus(bgMember), "running");
  assert.equal(resolveEffectiveWaveMemberStatus(errMember), "failed");
  assert.equal(resolveEffectiveWaveMemberStatus(cancelMember), "cancelled");

  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="en-US">
      <ConversationAgentWaveGroup
        context={
          { sessionId: "sess_parent", workspacePath: "/repo" } as ConversationRowRenderContext
        }
        item={{
          kind: "agentWaveGroup",
          key: "agentWave:wave:status",
          rowId: 30,
          waveId: "wave:status",
          items: [bgMember, errMember, cancelMember],
        }}
      />
    </LCodeIntlProvider>,
  );
  assert.match(html, /1 running/);
  assert.match(html, /1 failed/);
  assert.match(html, /1 stopped/);
});

test("non-consecutive wave groups sharing fallback assistantResponseId receive unique keys and waveIds", () => {
  const [t1, s1] = makeAgentPair({
    toolRowId: 40,
    subagentRowId: 41,
    toolCallId: "tc_n1",
    childSessionId: "child_n1",
    description: "First A",
    status: "success",
    assistantResponseId: "resp_shared",
  });
  const [t2, s2] = makeAgentPair({
    toolRowId: 42,
    subagentRowId: 43,
    toolCallId: "tc_n2",
    childSessionId: "child_n2",
    description: "First B",
    status: "success",
    assistantResponseId: "resp_shared",
  });
  const separatorTool: ToolCallRow = {
    rowId: 44,
    turnId: "turn_1",
    createdAt: 1_700_000_000_002,
    createdAtSeq: 44,
    kind: "toolCall",
    toolCallId: "tc_mid",
    toolName: "Read",
    status: "success",
    inputText: '{"file_path":"a.ts"}',
    input: { file_path: "a.ts" },
  };
  const [t3, s3] = makeAgentPair({
    toolRowId: 45,
    subagentRowId: 46,
    toolCallId: "tc_n3",
    childSessionId: "child_n3",
    description: "Second A",
    status: "success",
    assistantResponseId: "resp_shared",
  });
  const [t4, s4] = makeAgentPair({
    toolRowId: 47,
    subagentRowId: 48,
    toolCallId: "tc_n4",
    childSessionId: "child_n4",
    description: "Second B",
    status: "success",
    assistantResponseId: "resp_shared",
  });

  const items = buildAssistantWorkRenderItems([t1, s1, t2, s2, separatorTool, t3, s3, t4, s4], {
    messageStreamShowReasoning: false,
  });

  assert.equal(items.length, 3);
  assert.equal(items[0]!.kind, "agentWaveGroup");
  assert.equal(items[2]!.kind, "agentWaveGroup");
  if (items[0]!.kind === "agentWaveGroup" && items[2]!.kind === "agentWaveGroup") {
    assert.equal(items[0]!.key, "agentWave:resp:resp_shared");
    assert.equal(items[0]!.waveId, "resp:resp_shared");
    assert.equal(items[2]!.key, "agentWave:resp:resp_shared#2");
    assert.equal(items[2]!.waveId, "resp:resp_shared#2");
  }
});
