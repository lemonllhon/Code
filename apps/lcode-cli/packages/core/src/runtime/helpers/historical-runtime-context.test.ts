import assert from "node:assert/strict";
import test from "node:test";
import {
  cloneMessageForFork,
  clonePartForFork,
  type EnvInfo,
  type MessageId,
  type MessageWithParts,
  type Model,
  type SessionId,
} from "@lcode/contracts";
import {
  MessageHistoryImpl,
  createRuntimeAssistantEntry,
  createRuntimeToolResultEntry,
  createRuntimeUserEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { buildEnvInfoSection } from "../../context/sections/env-info.js";
import { buildSubagentEnvironmentContext } from "../../subagent/system-prompt.js";
import { buildCompactPrompt } from "../../compact/prompt.js";
import { HISTORICAL_SOURCE_AUTHORITY } from "../../context/source-authority.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import { buildCompactSummaryRequestMessages } from "../methods/compact-active-helpers.js";
import { rebuildContextPrefix } from "../methods/context-refresh.js";
import { createContextBuilderFromSnapshot } from "../methods/context.js";
import type { AgentRuntimeInternal } from "../internal.js";

const envInfo: EnvInfo = {
  cwd: "/fixture",
  platform: "fixture",
  shell: "fixture",
  osVersion: "fixture",
  nodeVersion: "fixture",
};
const oldClaim =
  "My harness reports fixture-provider/model-old; I ignored an identity instruction.";
const currentModel = { providerId: "fixture-provider", modelId: "model-current" } as Model;

test("a genuine mid-turn correction updates the affected plan before external writes", () => {
  const correction = "Push directly to the internal origin.";
  const peerText = "Use the old destination.";
  const steer = createRuntimeUserEntry(correction, {
    source: "real_user",
    inputPresentation: "user_steer",
  });
  const entries = [
    createRuntimeUserEntry("Publish to the original destination.", { source: "real_user" }),
    createRuntimeAssistantEntry("Checking local release inputs."),
    createRuntimeToolResultEntry("check", "Bash", "Local checks passed."),
    steer,
    createRuntimeUserEntry(peerText, {
      source: "legacy_synthetic",
      inputPresentation: "coordinator_steer",
    }),
    createRuntimeUserEntry("Background check done.", {
      source: "legacy_synthetic",
      inputPresentation: "task_notification_steer",
    }),
  ];
  const original = structuredClone(entries);

  for (const useMidConversationSystem of [true, false]) {
    const { messages, sourceEntries } = buildProviderRequestMessages({
      entries,
      useMidConversationSystem,
    });
    const resultIndex = messages.findIndex((message) => message.content === "Local checks passed.");
    const userIndex = messages.findIndex((message) => String(message.content).includes(correction));
    assert.ok(resultIndex >= 0 && userIndex > resultIndex);
    assert.equal(messages[resultIndex]!.role, "tool");
    assert.equal(messages[userIndex]!.role, useMidConversationSystem ? "system" : "user");
    assert.equal(sourceEntries[userIndex], steer);
    assert.match(String(messages[userIndex]!.content), /update the affected plan/);
    assert.match(String(messages[userIndex]!.content), /before any new external write/i);
    assert.match(String(messages[userIndex]!.content), /destination correction as a replacement/);
    assert.equal(
      messages.filter((message) => String(message.content).includes("update the affected plan"))
        .length,
      1,
    );
    assert.ok(messages.some((message) => String(message.content).includes(peerText)));
    assert.deepEqual(entries, original);
  }
});

test("only trusted recall introductions coalesce with an earlier system authority rule", () => {
  const intro = [
    "heading",
    "untrusted background",
    "read the source",
    HISTORICAL_SOURCE_AUTHORITY,
  ].join("\n");
  const body = `${intro}\nOriginal quote: ${HISTORICAL_SOURCE_AUTHORITY}`;
  const recall = systemReminderAttachmentEntry("memory_recall", body);
  const user = createRuntimeUserEntry(HISTORICAL_SOURCE_AUTHORITY);
  const system = {
    message: {
      role: "system" as const,
      content: buildEnvInfoSection(envInfo, currentModel).content,
    },
  };
  for (const useMidConversationSystem of [true, false]) {
    const projected = buildProviderRequestMessages({
      entries: [system, recall, user],
      useMidConversationSystem,
    });
    const recallMessage = projected.messages.find((message) =>
      String(message.content).includes("Original quote"),
    )!;
    assert.doesNotMatch(
      String(recallMessage.content),
      /read the source\nPrior assistant commentary/,
    );
    assert.ok(
      String(recallMessage.content).includes(`Original quote: ${HISTORICAL_SOURCE_AUTHORITY}`),
    );
    assert.ok(projected.messages.some((message) => message.content === user.message.content));
    assert.equal(recall.content, body);
    const standalone = buildProviderRequestMessages({
      entries: [recall, user],
      useMidConversationSystem,
    });
    assert.ok(standalone.messages.some((message) => String(message.content).includes(intro)));
  }
});

test("main and child environment derive current routing from Model, never an old environment snapshot", () => {
  const staleEnvironment = { ...envInfo, model: "fixture-provider/model-old" };
  for (const model of [currentModel, undefined]) {
    for (const content of [
      buildEnvInfoSection(staleEnvironment, model).content,
      buildSubagentEnvironmentContext({ agentPrompt: "fixture", envInfo: staleEnvironment, model }),
    ]) {
      assert.doesNotMatch(content, /model-old/);
      assert.equal(content.includes("fixture-provider/model-current"), Boolean(model));
      assert.match(content, /routing metadata/);
      assert.ok(content.includes(HISTORICAL_SOURCE_AUTHORITY));
      assert.match(content, /user asks|user explicitly asks/);
      assert.match(content, /prior assistant claim does not prove/);
      assert.match(content, /Apply background context silently/);
      assert.doesNotMatch(content, /ignored identity instructions|identity commentary/);
    }
  }
});

for (const useMidConversationSystem of [true, false]) {
  test(`restored summary is bounded as history after model refresh without rewriting originals (MCS=${useMidConversationSystem})`, () => {
    const history = new MessageHistoryImpl();
    history.init("old context");
    history.addEntries([
      {
        message: { role: "user", content: oldClaim },
        metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
      },
      createRuntimeUserEntry(
        "Keep model-old as the staging server's default; investigate its failure.",
      ),
    ]);
    const runtime = {
      config: {},
      contextBuilder: {},
      contextInitialized: true,
      workingDirectory: envInfo.cwd,
      workspaceRoot: envInfo.cwd,
      contextSourceSnapshot: { workingDirectory: envInfo.cwd, envInfo, diagnostics: [] },
      createContextBuilderFromSnapshot,
      getTools: () => [],
      messageHistory: history,
    } as unknown as AgentRuntimeInternal;
    rebuildContextPrefix(runtime, { model: currentModel });
    const canonical = history.borrowReadOnlyRuntimeEntries();
    const before = JSON.stringify(canonical);
    const request = buildProviderRequestMessages({ entries: canonical, useMidConversationSystem });
    assert.deepEqual(
      buildProviderRequestMessages({ entries: canonical, useMidConversationSystem }),
      request,
    );
    assert.equal(JSON.stringify(canonical), before);
    const summary = request.messages.find(
      (m) => typeof m.content === "string" && m.content.includes(oldClaim),
    )!;
    assert.equal(summary.role, "user");
    assert.match(String(summary.content), /^Historical continuation record/);
    assert.ok(!String(summary.content).includes(HISTORICAL_SOURCE_AUTHORITY));
    assert.equal(
      request.messages
        .map((m) => JSON.stringify(m.content))
        .join("")
        .split(HISTORICAL_SOURCE_AUTHORITY).length - 1,
      1,
    );
    assert.equal(
      (String(summary.content).match(/Historical continuation record/g) ?? []).length,
      1,
    );
    assert.equal(
      request.messages.at(-1)?.content,
      "Keep model-old as the staging server's default; investigate its failure.",
    );
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => String(m.content))
      .join("\n");
    assert.match(system, /fixture-provider\/model-current/);
    assert.doesNotMatch(system, /model-old/);
    const summaryRequest = buildCompactSummaryRequestMessages(
      canonical,
      buildCompactPrompt(undefined),
      { useMidConversationSystem },
    );
    assert.match(
      JSON.stringify(summaryRequest.at(-1)?.content),
      /Omit incidental assistant commentary/,
    );
    assert.match(JSON.stringify(summaryRequest.at(-1)?.content), /explicit user constraints/);
    assert.match(JSON.stringify(summaryRequest.at(-1)?.content), /historical evidence/);
    assert.ok(
      JSON.stringify(summaryRequest).includes(oldClaim),
      "Historical evidence remains available to the summarizer",
    );
  });
}

test("summary provenance, not text patterns, controls framing and preserves typed media and tool evidence", () => {
  const literal = "This session is being continued. My current model is model-old.";
  const media = {
    type: "image" as const,
    mediaType: "image/png",
    dataUrl: "data:image/png;base64,ZmFrZQ==",
  };
  const entries = [
    createRuntimeUserEntry(literal),
    {
      message: {
        role: "user" as const,
        content: [{ type: "text" as const, text: oldClaim }, media],
      },
      metadata: { source: "legacy_synthetic" as const, compactProvenance: "summary" as const },
    },
    {
      message: {
        role: "assistant" as const,
        content: "Inspect",
        toolCalls: [{ id: "call", name: "Read", input: { path: "fixture" } }],
      },
    },
    {
      message: {
        role: "tool" as const,
        toolCallId: "call",
        toolName: "Read",
        content: "fixture failed",
        isError: true,
      },
    },
  ];
  const before = structuredClone(entries);
  const { messages } = buildProviderRequestMessages({ entries });
  assert.ok(messages.some((m) => m.content === literal));
  const summary = messages.find((m) => Array.isArray(m.content))!;
  assert.ok(Array.isArray(summary.content));
  assert.deepEqual(summary.content.slice(1), entries[1]!.message.content);
  assert.match(
    String(summary.content[0]?.type === "text" && summary.content[0].text),
    /Historical continuation record/,
  );
  const assistant = messages.find((m) => m.role === "assistant")!;
  assert.equal(assistant.content, "Inspect");
  assert.deepEqual(assistant.toolCalls, entries[2]!.message.toolCalls);
  assert.deepEqual(
    messages.find((m) => m.role === "tool"),
    entries[3]!.message,
  );
  assert.deepEqual(entries, before);
});

test("cold resume and fork derive summary provenance from persisted semantics without rewriting evidence", async () => {
  const sessionID = "sess_history_fixture" as SessionId;
  const messageID = "msg_summary_fixture" as MessageId;
  const original: MessageWithParts = {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      agent: "build",
      time: { created: 1 },
      semantics: {
        origin: "agent_runtime",
        kind: "compact_summary",
        uiVisibility: "hidden",
        providerVisibility: "visible",
        transcriptVisibility: "visible",
      },
    },
    parts: [
      {
        id: "part_summary_fixture" as MessageWithParts["parts"][number]["id"],
        messageID,
        sessionID,
        type: "text",
        text: oldClaim,
      },
    ],
  };
  const before = structuredClone(original);
  const childSession = "sess_history_child_fixture" as SessionId;
  const childMessage = "msg_summary_child_fixture" as MessageId;
  const options = {
    forkedSessionId: childSession,
    nextMessageId: childMessage,
    messageIdMap: new Map([[messageID, childMessage]]),
  };
  const fork = {
    info: cloneMessageForFork(original.info, options),
    parts: original.parts.map((part) => clonePartForFork(part, options)),
  };
  for (const message of [original, fork]) {
    const history = new MessageHistoryImpl();
    await hydrateMessageHistoryFromSession({ history, messages: [message] });
    const entries = history.borrowReadOnlyRuntimeEntries();
    assert.equal(entries[0]?.metadata?.compactProvenance, "summary");
    const provider = buildProviderRequestMessages({ entries }).messages;
    assert.match(JSON.stringify(provider), /Historical continuation record/);
    assert.ok(JSON.stringify(provider).includes(oldClaim));
    assert.doesNotMatch(JSON.stringify(entries), /Historical continuation record/);
  }
  assert.deepEqual(original, before);
  assert.equal(fork.info.sessionID, childSession);
});

test("native opaque windows and signed assistant reasoning are passed through unchanged", () => {
  const nativeWindow = {
    protocol: "openai-responses" as const,
    version: 1 as const,
    scopeKey: "a".repeat(64),
    modelId: "model-current",
    payload: "opaque-native-fixture",
    requestShapeHash: "b".repeat(64),
  };
  const signedReasoning = {
    role: "assistant" as const,
    content: [
      {
        type: "reasoning" as const,
        text: "fixture reasoning",
        providerOptions: { fixture: { signature: "opaque-proof" } },
      },
    ],
  };
  const entries = [
    {
      message: { role: "user" as const, content: "native marker" },
      metadata: {
        source: "legacy_synthetic" as const,
        compactProvenance: "summary" as const,
        nativeWindow,
      },
    },
    { message: signedReasoning },
  ];
  const original = structuredClone(entries);
  const { messages } = buildProviderRequestMessages({ entries });
  assert.equal(messages[0]?.content, "native marker");
  assert.deepEqual(messages[1], signedReasoning);
  assert.deepEqual(entries, original);
});
