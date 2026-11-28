import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowEngine } from "../apps/lcode-cli/packages/dynamic-workflow/src/engine/engine.ts";
import { InMemoryJournalStore } from "../apps/lcode-cli/packages/dynamic-workflow/src/engine/journal-memory.ts";
import { createAgentRuntimeWorkflowDriver } from "../apps/lcode-cli/packages/bootstrap/src/app/workflow-driver.ts";
import { registerMcpTools } from "../apps/lcode-cli/packages/core/src/mcp/index.ts";
import { createMockRuntime } from "../apps/lcode-cli/packages/core/src/runtime/methods/lint-runtime-fixture.ts";
const tick = () => new Promise((resolve) => setImmediate(resolve));
function workflow(t, specs, makeRuntime, transcript) {
  const journal = new InMemoryJournalStore();
  const sink = new Proxy(
    {},
    {
      get:
        (_, key) =>
        (...args) =>
          engine[key](...args),
    },
  );
  const driver = createAgentRuntimeWorkflowDriver({
    runId: "run",
    journal,
    emit: () => {},
    runtimeFactory: (options) => ({
      construct: () => makeRuntime(options),
      initialize: async () => {},
    }),
    actorTranscriptStore: transcript,
  })(sink);
  const engine = new WorkflowEngine({
    runId: "run",
    driver,
    caps: { maxConcurrency: 1 },
    askSpecs: new Map(Object.entries(specs)),
    validate: () => [],
  });
  t.after(() => driver.dispose());
  return { engine, journal, actor: engine.createActor("actor#1", "writer") };
}
test("two length stops deliver one complete answer to the next workflow step", async (t) => {
  const texts = ["AAA", "-middle-", "BBB"],
    requests = [];
  const { engine, journal, actor } = workflow(
    t,
    { "ask#1": { typed: false }, "ask#2": { typed: false } },
    ({ sessionId }) => {
      const { runtime, model } = createMockRuntime(
        { taskType: "workflow_child" },
        undefined,
        sessionId,
      );
      model.streamText = async function* (request) {
        const step = requests.length;
        requests.push(request);
        yield { type: "text_start", id: "out" };
        yield { type: "text_delta", id: "out", text: texts[step] ?? "done" };
        yield { type: "text_end", id: "out" };
        yield {
          type: "finish",
          finishReason: step < 2 ? "length" : "stop",
          usage: { inputTokens: 10, outputTokens: 2 },
        };
      };
      return runtime;
    },
  );
  const answer = await engine.ask("ask#1", actor, "write");
  assert.equal(answer, texts.join(""));
  assert.equal(journal.getNode("run", "ask#1", 1).result, answer);
  await engine.ask("ask#2", actor, answer);
  assert.equal(requests.length, 4);
  assert.ok(JSON.stringify(requests[3].messages).includes(answer));
});
for (const nudge of [false, true])
  test(
    nudge
      ? "nudge accumulates all requests and commits only the final boundary"
      : "FIFO successor preserves accepted predecessor usage and boundary",
    async (t) => {
      const tail = Promise.withResolvers();
      let turn = 0;
      const markers = [];
      const { engine, journal, actor } = workflow(
        t,
        { "ask#1": { typed: true }, "ask#2": { typed: false } },
        ({ submitPort, sessionId }) => ({
          executeTurn: async () => {
            const index = ++turn;
            if (index === (nudge ? 2 : 1)) {
              await submitPort.respond({
                result: "ok",
                toolCallId: "submit",
                trace: { traceId: "t", sessionId },
              });
              if (!nudge) await tail.promise;
            }
            return {
              response: "done",
              events: [],
              usage: { totalTokens: index === 1 ? 70 : 11, modelRequestCount: index === 1 ? 2 : 1 },
            };
          },
          closeBrowserSession: async () => {},
        }),
        { messages: async () => Array(2 * turn).fill({}) },
      );
      const put = journal.putNode.bind(journal);
      journal.putNode = (row) => {
        if (row.messageBoundary !== undefined) markers.push(row.status);
        put(row);
      };
      const a = engine.ask("ask#1", actor, "first");
      const b = nudge ? undefined : engine.ask("ask#2", actor, "second");
      await a;
      await tick();
      tail.resolve();
      await b;
      await tick();
      const first = journal.getNode("run", "ask#1", 1);
      assert.equal(journal.getRun("run").spentTokens, 81);
      assert.equal(first.stats.tokens, nudge ? 81 : 70);
      assert.equal(first.stats.turns, nudge ? 3 : 2);
      assert.equal(first.messageBoundary, nudge ? 4 : 2);
      // 同一 turn 的重报不得重复收取 token 或请求数。
      engine.askStats({ siteId: "ask#1", ordinal: 1 }, { tokens: 999, turns: 1, toolCalls: 0 }, 1);
      assert.equal(journal.getRun("run").spentTokens, 81);
      assert.equal(journal.getNode("run", "ask#1", 1).stats.tokens, first.stats.tokens);
      if (b) {
        const second = journal.getNode("run", "ask#2", 1);
        assert.equal(second.stats.tokens, 11);
        assert.equal(second.messageBoundary, 4);
      }
      assert.ok(markers.every((status) => status === "completed"));
    },
  );
test("a tool call ends the truncated preamble before the final answer", async () => {
  const name = "mcp__fixture__inspect";
  const { runtime, model } = createMockRuntime({ mode: "yolo", toolAllowlist: [name] });
  let toolCalls = 0,
    requests = 0;
  registerMcpTools(
    runtime.registry,
    {
      callTool: async () => {
        toolCalls++;
        return { content: [{ type: "text", text: "evidence" }] };
      },
    },
    [{ serverName: "fixture", toolName: "inspect", inputSchema: { type: "object" } }],
  );
  model.streamText = async function* () {
    const step = ++requests;
    yield { type: "text_delta", text: ["preamble", "before tool", "final-", "answer"][step - 1] };
    if (step === 2) yield { type: "tool_call", toolCall: { id: "inspect", name, input: {} } };
    yield {
      type: "finish",
      finishReason: step === 2 ? "tool-calls" : step === 4 ? "stop" : "length",
      usage: { inputTokens: 10, outputTokens: 1 },
    };
  };
  assert.equal((await runtime.executeTurn("inspect")).response, "final-answer");
  assert.equal(toolCalls, 1);
  assert.equal(requests, 4);
});
test("exhausted output continuations do not settle a partial answer as success", async () => {
  let requests = 0;
  const { runtime, model, storedEvents } = createMockRuntime();
  model.streamText = async function* () {
    requests++;
    yield { type: "text_delta", text: "unfinished" };
    yield { type: "finish", finishReason: "length", usage: { inputTokens: 10, outputTokens: 1 } };
  };
  await assert.rejects(
    runtime.executeTurn("write"),
    (error) => error.context?.reason === "model_output_limit_exceeded",
  );
  assert.equal(requests, 4);
  assert.equal(storedEvents.filter((e) => e.payload?.resultType === "success").length, 0);
});
test("parent completes its output continuation before the queued workflow result", async () => {
  const { runtime, model, storedEvents } = createMockRuntime();
  const seen = [];
  const processed = Promise.withResolvers();
  runtime.eventSinks.add({
    onSessionEvent(event) {
      if (event.payload?.resultType === "success" && event.payload.workflowResultConsumed)
        processed.resolve();
    },
  });
  model.streamText = async function* (request) {
    const step = seen.push(JSON.stringify(request.messages).includes("notice-token"));
    if (step === 1)
      runtime.enqueueBackgroundTaskNotification({
        text: "notice-token",
        originMeta: { backgroundSource: "workflow", title: "wf", workId: "w" },
        traceContext: runtime.rootTraceContext,
      });
    yield { type: "text_delta", text: "seg" + step };
    yield {
      type: "finish",
      finishReason: step === 1 ? "length" : "stop",
      usage: { inputTokens: 10, outputTokens: 1 },
    };
  };
  assert.equal((await runtime.executeTurn("write")).response, "seg1seg2");
  await processed.promise;
  assert.deepEqual(seen, [false, false, true]);
  assert.deepEqual(
    storedEvents
      .filter((e) => e.payload?.resultType === "success")
      .map((e) => Boolean(e.payload.workflowResultConsumed)),
    [false, true],
  );
});
