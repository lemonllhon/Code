import assert from "node:assert/strict";
import test from "node:test";
import { buildRequestUserContextSection } from "./sections/request-user-context.js";
import { collectContextSourceStatistics } from "./source-statistics.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../agent/message-history.js";
import { getSystemReminderDescriptor } from "../system-reminder/source.js";
import type { ContextSection } from "./types.js";
import { structuralSize } from "./structural-size.js";

test("zero-tool reminder is runtime-local and counts as an attachment without exposing its body", () => {
  const reminder = systemReminderAttachmentEntry("zero_tool_turn", "restricted");
  const descriptor = getSystemReminderDescriptor("zero_tool_turn");
  assert.equal(descriptor.lifecycle, "runtime_local");
  assert.equal(descriptor.evidenceLabel, "sr.zero_tool_turn");
  const result = collectContextSourceStatistics([], [reminder]);
  assert.equal(result.sourceCharacters.other_attachment, reminder.content.length);
  assert.doesNotMatch(JSON.stringify(result), /restricted/);
});

test("reasoning, arguments, exposed schemas, summary and tail use distinct numeric estimates", () => {
  const entries = [
    {
      message: { role: "user", content: "summary" },
      metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
    },
    {
      message: {
        role: "assistant",
        content: [
          { type: "reasoning", text: "think" },
          { type: "text", text: "tail" },
        ],
        toolCalls: [{ id: "fixture", name: "Read", input: { file_path: "private" } }],
      },
      metadata: { source: "legacy_synthetic", compactProvenance: "preserved_tail" },
    },
  ] as RuntimeMessageEntry[];
  const result = collectContextSourceStatistics([], entries, [
    { name: "Read", description: "fixture", inputSchema: { type: "object" } },
  ]);
  assert.equal(result.sourceCharacters.compact_summary, 7);
  assert.equal(result.sourceCharacters.preserved_tail, 4);
  assert.equal(result.sourceCharacters.reasoning, 5);
  assert.equal(result.sourceCharacters.conversation, 0);
  assert.ok(result.sourceCharacters.tool_arguments > 7);
  assert.ok(result.sourceCharacters.tool_definitions > 7);
  assert.doesNotMatch(JSON.stringify(result), /private|fixture/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  Object.defineProperty(cyclic, "danger", {
    enumerable: true,
    get() {
      throw Error("must not read getter");
    },
  });
  assert.equal(structuralSize(cyclic).truncated, true);
  assert.equal(structuralSize(Array.from({ length: 30_000 }, () => 1)).truncated, true);
});

test("structured search and handoff diagnostics contain numeric estimates without evidence text", () => {
  const entries = [
    { message: { role: "tool", toolName: "Grep", content: "fixture" } },
    {
      message: {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "handoff",
            name: "Agent",
            input: {
              investigation: {
                knownFacts: ["private fact"],
                evidence: [{ file_path: "/private/path" }],
              },
            },
          },
        ],
      },
    },
  ] as RuntimeMessageEntry[];
  const result = collectContextSourceStatistics([], entries);
  assert.equal(result.sourceCharacters.search_output, 7);
  assert.equal(result.investigationHandoffs, 1);
  assert.equal(result.investigationEvidenceReferences, 1);
  assert.doesNotMatch(JSON.stringify(result), /private|fixture/);
});

test("prefix contributions distinguish instructions and memory without changing their text or leaking content", () => {
  const section = buildRequestUserContextSection({
    memoryRoot: "/private/memory",
    memoryIndexContent: "- fixture preference",
    userInstructions: {
      filePath: "/private/AGENTS.md",
      fileName: "AGENTS.md",
      content: "fixture instruction",
      bytesRead: 19,
      sizeBytes: 19,
      truncated: false,
    },
  })!;
  const result = collectContextSourceStatistics([section], []);
  assert.ok(result.sourceCharacters.user_instructions > 0);
  assert.ok(result.sourceCharacters.memory_index > 0);
  assert.equal(
    Object.values(result.sourceCharacters).reduce((n, v) => n + v, 0),
    section.chars,
  );
  assert.match(section.content, /fixture instruction/u);
  assert.match(section.content, /fixture preference/u);
  assert.doesNotMatch(JSON.stringify(result), /private|fixture instruction|fixture preference/u);
});

test("typed attachments and actual tool-result names determine categories without parsing arbitrary text", () => {
  const entries: RuntimeMessageEntry[] = [
    { kind: "attachment", content: "mem", metadata: { source: "memory_recall" } },
    { kind: "attachment", content: "prior", metadata: { source: "session_recall" } },
    ...["Skill", "Read", "Bash", "Edit", "Other"].map((name) => ({
      message: { role: "tool" as const, toolName: name, toolCallId: name, content: "1234" },
    })),
    {
      message: { role: "user", content: "Project memory recall: user text remains conversation" },
      metadata: { source: "real_user" },
    },
    {
      message: {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "write",
            name: "Edit",
            input: {
              file_path: "/private/file",
              old_string: "a",
              new_string: "b",
              additional_edits: [{ old_string: "c", new_string: "d" }],
            },
          },
        ],
      },
    },
  ];
  const original = structuredClone(entries);
  const first = collectContextSourceStatistics([], entries);
  assert.equal(first.sourceCharacters.project_memory_recall, 3);
  assert.equal(first.sourceCharacters.history_recall, 5);
  for (const source of [
    "skill_body",
    "read_output",
    "shell_output",
    "edit_receipt",
    "other_tool_output",
  ] as const)
    assert.equal(first.sourceCharacters[source], 4);
  assert.equal(first.historyWriteCalls, 1);
  assert.equal(first.declaredEditReplacements, 2);
  assert.deepEqual(collectContextSourceStatistics([], entries), first);
  assert.deepEqual(entries, original);
  assert.doesNotMatch(JSON.stringify(first), /private\/file|old_string|user text/u);
});

test("prefix estimates are not counted twice and media bodies are never decoded or serialized", () => {
  const section = { source: "skills", chars: 7 } as ContextSection;
  const media = {
    type: "image",
    get data(): never {
      throw new Error("must not inspect media");
    },
  };
  const entries = [
    { kind: "attachment", content: "prefix", metadata: { source: "skills_listing" } },
    { message: { role: "tool", toolName: "Read", content: [{ type: "text", text: "ok" }, media] } },
  ] as RuntimeMessageEntry[];
  const output = collectContextSourceStatistics([section], entries);
  assert.equal(output.sourceCharacters.skill_catalog, 7);
  assert.equal(output.sourceCharacters.read_output, 2);
  assert.equal(output.sourceCharacters.prefix_unattributed, 0);
  assert.equal(collectContextSourceStatistics([], entries).sourceCharacters.prefix_unattributed, 6);
});

test("repeated single edits are counted without retaining or logging their declared paths", () => {
  const entries = Array.from({ length: 3 }, (_, index) => ({
    message: {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `edit-${index}`,
          name: "Edit",
          input: { file_path: "/private/repeated.ts", old_string: "a", new_string: "b" },
        },
      ],
    },
  })) as RuntimeMessageEntry[];
  const result = collectContextSourceStatistics([], entries);
  assert.equal(result.repeatedDeclaredPathEdits, 2);
  assert.equal(result.declaredEditReplacements, 3);
  assert.doesNotMatch(JSON.stringify(result), /private|repeated\.ts/u);
  for (const [index, entry] of entries.entries()) {
    if (entry.kind !== "attachment")
      (entry.message.toolCalls![0]!.input as Record<string, unknown>).projectMemberId =
        `member-${index}`;
  }
  assert.equal(collectContextSourceStatistics([], entries).repeatedDeclaredPathEdits, 0);
});

test("valid runtime-only source kinds do not require a system-reminder descriptor", () => {
  const entries: RuntimeMessageEntry[] = [
    { kind: "attachment", content: "shared", metadata: { source: "shared_context" } },
  ];
  assert.equal(collectContextSourceStatistics([], entries).sourceCharacters.other_attachment, 6);
});

test("memory-only context labels the index as historical material independently of rules", () => {
  const section = buildRequestUserContextSection({
    memoryRoot: "/memory",
    memoryIndexContent: "old fact",
  })!;
  assert.match(section.content, /historical/i);
  assert.doesNotMatch(section.content, /# agentsMd|MUST follow them exactly/u);
});
