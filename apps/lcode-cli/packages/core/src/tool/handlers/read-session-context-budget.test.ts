import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  getCurrentModelInvocationContext,
  ModelRetryBudget,
  ReadSessionContextOutputSchema,
  type MessageId,
  type MessageWithParts,
  type Model,
  type PartId,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { readSessionContextToolEntry } from "./read-session-context.js";

const directory = resolve("fixture-project");
const target = "sess_fixture" as SessionId;
const evidence = "confirmed fixture requirement";
const input = { sessionId: target, query: evidence, strategy: "relevant", maxTokens: 1000 };

function createContext(
  count: number,
  generateText: Model["generateText"],
  abortSignal = new AbortController().signal,
): ToolExecutionContext {
  const messages: MessageWithParts[] = Array.from({ length: count }, (_, index) => {
    const id = `msg_${index}` as MessageId;
    return {
      info: { id, role: "user", sessionID: target, time: { created: index }, agent: "build" },
      parts: [{
        type: "text",
        id: `part_${index}` as PartId,
        messageID: id,
        sessionID: target,
        text: index === count - 1 ? evidence : `older item ${index} ${"x".repeat(3000)}`,
      }],
    };
  });
  return {
    abortSignal,
    sessionId: "sess_current" as SessionId,
    workspaceRoot: directory,
    workingDirectory: directory,
    toolCallId: "tool_fixture",
    traceId: "trace_fixture",
    model: {
      generateText,
      optionSpecs: { reasoningLevel: { values: ["low"] }, maxOutputTokens: { max: 8000 } },
    } as Model,
    sessionStore: {
      getSession: async () => ({ id: target, directory, title: "Fixture transcript" }),
      messages: async () => messages,
    } as SessionStorePort,
  } as ToolExecutionContext;
}

async function run(context: ToolExecutionContext) {
  return ReadSessionContextOutputSchema.parse(
    await readSessionContextToolEntry.handler(input, context),
  );
}

test("long relevant history returns bounded, traceable evidence without a model request", async () => {
  let requests = 0;
  const output = await run(createContext(100, async () => {
    requests++;
    throw new Error("unexpected model request");
  }));
  assert.equal(requests, 0);
  assert.equal(output.source, "local");
  assert.equal(output.truncated, true);
  assert.match(output.content, /confirmed fixture requirement/u);
  assert.ok(output.references?.some((ref) => ref.messageId === "msg_99"));
  assert.ok(output.content.length <= 4000);
});

test("short relevant history uses a single physical attempt", async () => {
  let requests = 0;
  const output = await run(createContext(1, async () => {
    requests++;
    assert.equal(getCurrentModelInvocationContext()?.modelRetryBudget, ModelRetryBudget.SingleAttempt);
    return { text: evidence } as Awaited<ReturnType<Model["generateText"]>>;
  }));
  assert.equal(requests, 1);
  assert.equal(output.source, "lite");
});

test("the auxiliary deadline returns local evidence even if the model ignores cancellation", async (t) => {
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const output = await run(createContext(1, (request) => {
    deadline.abort(new DOMException("fixture deadline", "TimeoutError"));
    assert.equal(request.options?.abortSignal?.reason, deadline.signal.reason);
    return new Promise(() => {});
  }));
  assert.equal(timeout.mock.calls[0]?.arguments[0], 20_000);
  assert.equal(output.source, "fallback");
  assert.match(output.content, /confirmed fixture requirement/u);
});

test("cancelling the parent rejects the read instead of returning a fallback", async () => {
  const parent = new AbortController();
  const cancel = new Error("fixture cancellation");
  await assert.rejects(run(createContext(1, () => {
    parent.abort(cancel);
    return new Promise(() => {});
  }, parent.signal)), (error) => error === cancel);
});
