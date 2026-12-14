import assert from "node:assert/strict";
import test from "node:test";
import { MessageHistoryImpl, type ModelInputMessage } from "../../agent/message-history.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import { projectCompactSummaryTranscript } from "./compact-summary-transcript.js";
import {
  foldToolInputForCompactSummary,
  projectOversizedHistoricalWriteArguments,
} from "./tool-argument-offload.js";

test("C13 sliding-window offloads older succeeded Write arguments while preserving recent within budget", () => {
  const history = new MessageHistoryImpl();
  history.addUser("write several modules");
  for (let i = 0; i < 4; i += 1) {
    history.addAssistant(`writing file ${i}`, [
      {
        id: `write-${i}`,
        name: "Write",
        input: {
          file_path: `/workspace/mod-${i}.ts`,
          content: `// file-${i}\n` + "const x = 1;\n".repeat(3_500), // ~45k chars each
        },
      },
    ]);
    history.addToolResult(`write-${i}`, "Write", `Wrote /workspace/mod-${i}.ts`, true);
  }
  const canonicalSnapshot = JSON.stringify(history.borrowReadOnlyRuntimeEntries());
  const projected = buildProviderRequestMessages({
    entries: history.borrowReadOnlyRuntimeEntries(),
    applyCacheControl: false,
  }).messages;

  // Canonical history must remain untouched
  assert.equal(JSON.stringify(history.borrowReadOnlyRuntimeEntries()), canonicalSnapshot);

  // Latest 2 writes (~90k <= 120k) stay verbatim; older 2 writes are offloaded to compact stubs
  const assistantCalls = projected
    .filter((m) => m.role === "assistant" && m.toolCalls?.length)
    .map((m) => m.toolCalls![0]!);
  assert.equal(assistantCalls.length, 4);
  for (const idx of [0, 1]) {
    const stub = assistantCalls[idx]!.input as Record<string, unknown>;
    assert.equal(stub._lcode_omitted_tool_arguments, true);
    assert.equal(stub.file_path, `/workspace/mod-${idx}.ts`);
    assert.equal(stub.tool, "Write");
    assert.ok(Number(stub.originalChars) > 40_000);
    assert.ok(Number(stub.originalLines) > 3_000);
  }
  for (const idx of [2, 3]) {
    const kept = assistantCalls[idx]!.input as Record<string, unknown>;
    assert.equal(kept._lcode_omitted_tool_arguments, undefined);
    assert.match(String(kept.content), new RegExp(`file-${idx}`));
  }
});

test("C13 6x 600K succeeded Write calls shrink below 10K chars in projection while failed and pending calls stay intact", () => {
  const messages: ModelInputMessage[] = [{ role: "user", content: "generate large outputs" }];
  for (let i = 0; i < 6; i += 1) {
    messages.push({
      role: "assistant",
      content: `write ${i}`,
      toolCalls: [
        {
          id: `huge-${i}`,
          name: "Write",
          input: { file_path: `/workspace/huge-${i}.html`, content: "a".repeat(600_000) },
        },
      ],
    });
    messages.push({
      role: "tool",
      toolCallId: `huge-${i}`,
      toolName: "Write",
      isError: false,
      content: "Wrote file",
    });
  }
  // Failed Write and unanswered Edit must NEVER be offloaded
  messages.push({
    role: "assistant",
    content: "failed write",
    toolCalls: [
      {
        id: "failed-write",
        name: "Write",
        input: { file_path: "/workspace/failed.ts", content: "f".repeat(200_000) },
      },
    ],
  });
  messages.push({
    role: "tool",
    toolCallId: "failed-write",
    toolName: "Write",
    isError: true,
    content: "EACCES permission denied",
  });
  messages.push({
    role: "assistant",
    content: "pending edit",
    toolCalls: [
      {
        id: "pending-edit",
        name: "Edit",
        input: {
          file_path: "/workspace/pending.ts",
          old_string: "o".repeat(100_000),
          new_string: "n".repeat(100_000),
        },
      },
    ],
  });

  const result = projectOversizedHistoricalWriteArguments(messages);
  assert.equal(result.offloadedCalls, 6);
  assert.ok(result.savedChars > 3_500_000);

  const succeededStubs = result.messages
    .flatMap((m) => m.toolCalls ?? [])
    .filter((c) => c.id.startsWith("huge-"));
  assert.equal(succeededStubs.length, 6);
  assert.ok(JSON.stringify(succeededStubs).length < 4_000);

  const failedCall = result.messages
    .flatMap((m) => m.toolCalls ?? [])
    .find((c) => c.id === "failed-write")!;
  assert.equal((failedCall.input as { content: string }).content.length, 200_000);

  const pendingCall = result.messages
    .flatMap((m) => m.toolCalls ?? [])
    .find((c) => c.id === "pending-edit")!;
  assert.equal((pendingCall.input as { new_string: string }).new_string.length, 100_000);
});

test("C13 small edits and non-write calls take zero-copy fast path", () => {
  const messages: ModelInputMessage[] = [
    { role: "user", content: "tiny edit" },
    {
      role: "assistant",
      content: "editing",
      toolCalls: [
        {
          id: "small-edit",
          name: "Edit",
          input: { file_path: "a.ts", old_string: "foo", new_string: "bar" },
        },
      ],
    },
    { role: "tool", toolCallId: "small-edit", toolName: "Edit", isError: false, content: "ok" },
  ];
  const result = projectOversizedHistoricalWriteArguments(messages);
  assert.equal(result.messages, messages);
  assert.equal(result.offloadedCalls, 0);
  assert.equal(result.savedChars, 0);
});

test("C13 compact summary transcript folds giant tool inputs and aggressive mode folds giant text blocks", () => {
  const foldedInput = foldToolInputForCompactSummary("Write", {
    file_path: "/workspace/report.md",
    content: "header\n" + "body-line\n".repeat(10_000) + "footer",
  }) as Record<string, unknown>;
  assert.equal(foldedInput.file_path, "/workspace/report.md");
  assert.ok(String(foldedInput.content).length < 5_000);
  assert.match(String(foldedInput.content), /header/);
  assert.match(String(foldedInput.content), /footer/);
  assert.match(String(foldedInput.content), /omitted \d+ chars across \d+ lines/);

  const messages: ModelInputMessage[] = [
    {
      role: "assistant",
      content: "Inspecting",
      toolCalls: [
        {
          id: "c1",
          name: "Write",
          input: { file_path: "big.ts", content: "x".repeat(200_000) },
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "c1",
      toolName: "Write",
      content: "S".repeat(60_000),
    },
    {
      role: "user",
      content: "FINAL_COMPACT_PROMPT_" + "P".repeat(20_000),
    },
  ];
  const normalSummary = projectCompactSummaryTranscript(messages);
  const normalJson = JSON.stringify(normalSummary[0]);
  assert.ok(normalJson.length < 10_000, "normal summary folds huge tool input");

  const aggressiveSummary = projectCompactSummaryTranscript(messages, { aggressive: true });
  const aggressiveToolResult = JSON.stringify(aggressiveSummary[1]);
  assert.ok(aggressiveToolResult.length < 15_000, "aggressive summary folds huge tool result text");
  // Final compact prompt must NEVER be truncated
  assert.match(JSON.stringify(aggressiveSummary[2]), /FINAL_COMPACT_PROMPT_P{20000}/);
});
