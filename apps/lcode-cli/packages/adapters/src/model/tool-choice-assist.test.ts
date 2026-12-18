import assert from "node:assert/strict";
import test from "node:test";
import {
  applyToolChoiceViolationAssist,
  clearToolChoiceViolationCache,
  detectToolChoiceViolation,
  hasRecentToolChoiceViolation,
  observeToolChoiceCompletion,
} from "./tool-choice-assist.js";

test("X07 tool-choice-assist detects none/required/tool violations and caches bounded key", () => {
  clearToolChoiceViolationCache();

  assert.equal(
    detectToolChoiceViolation({
      toolChoice: "none",
      toolCalls: [{ name: "Read" }],
      finishReason: "tool-calls",
    })?.reason,
    "tool_called_when_none",
  );
  assert.equal(
    detectToolChoiceViolation({
      toolChoice: "required",
      toolCalls: [],
      finishReason: "stop",
    })?.reason,
    "no_tool_called_when_required",
  );
  assert.equal(
    detectToolChoiceViolation({
      toolChoice: { type: "tool", toolName: "SubmitReport" },
      toolCalls: [{ name: "Read" }],
      finishReason: "tool-calls",
    })?.reason,
    "expected_tool_not_called",
  );
  assert.equal(
    detectToolChoiceViolation({
      toolChoice: { type: "tool", toolName: "SubmitReport" },
      toolCalls: [{ name: "SubmitReport" }],
      finishReason: "tool-calls",
    }),
    undefined,
  );

  const violation = observeToolChoiceCompletion({
    providerId: "p1",
    modelId: "m1",
    providerKind: "openai-compatible",
    toolChoice: "none",
    toolCalls: [{ name: "Bash" }],
    finishReason: "tool-calls",
  });
  assert.equal(violation?.reason, "tool_called_when_none");
  assert.equal(
    hasRecentToolChoiceViolation({
      providerId: "p1",
      modelId: "m1",
      providerKind: "openai-compatible",
      choiceKind: "none",
    }),
    true,
  );
});

test("X07 applyToolChoiceViolationAssist narrows tools safely without tool history and preserves tools when tool history exists", () => {
  clearToolChoiceViolationCache();

  const tools = [
    { name: "Read", description: "read", inputSchema: { type: "object" as const, properties: {} } },
    { name: "Submit", description: "submit", inputSchema: { type: "object" as const, properties: {} } },
  ];

  observeToolChoiceCompletion({
    providerId: "p2",
    modelId: "m2",
    providerKind: "openai-compatible",
    toolChoice: "none",
    toolCalls: [{ name: "Read" }],
    finishReason: "tool-calls",
  });

  // 无历史工具消息：安全剥离 tools + 尾部追加契约提醒
  const noHistory = applyToolChoiceViolationAssist({
    providerId: "p2",
    modelId: "m2",
    providerKind: "openai-compatible",
    toolChoice: "none",
    messages: [{ role: "user", content: "wrap up" }],
    tools,
  });
  assert.equal(noHistory.assisted, true);
  assert.equal(noHistory.tools, undefined);
  assert.equal(noHistory.messages.length, 2);
  assert.match(String(noHistory.messages[1]?.content), /Do NOT call any tools/);

  // 含历史 tool-call/tool-result：保留 tools 防 HTTP 400，仅追加尾部提醒
  const withHistory = applyToolChoiceViolationAssist({
    providerId: "p2",
    modelId: "m2",
    providerKind: "openai-compatible",
    toolChoice: "none",
    messages: [
      { role: "user", content: "read file" },
      { role: "tool", toolCallId: "1", toolName: "Read", content: "ok" },
    ],
    tools,
  });
  assert.equal(withHistory.assisted, true);
  assert.equal(withHistory.tools?.length, 2);
  assert.equal(withHistory.messages.length, 3);

  // 指定 tool 违例：无历史工具消息时收窄为仅目标工具
  observeToolChoiceCompletion({
    providerId: "p2",
    modelId: "m2",
    providerKind: "openai-compatible",
    toolChoice: { type: "tool", toolName: "Submit" },
    toolCalls: [],
    finishReason: "stop",
  });
  const narrowed = applyToolChoiceViolationAssist({
    providerId: "p2",
    modelId: "m2",
    providerKind: "openai-compatible",
    toolChoice: { type: "tool", toolName: "Submit" },
    messages: [{ role: "user", content: "submit now" }],
    tools,
  });
  assert.equal(narrowed.assisted, true);
  assert.deepEqual(
    narrowed.tools?.map((t) => t.name),
    ["Submit"],
  );
  clearToolChoiceViolationCache();
});
