import assert from "node:assert/strict";
import test from "node:test";
import {
  createRootTraceContext,
  getCurrentModelInvocationContext,
  ModelRetryBudget,
  type Model,
  type ModelInvocationContext,
  type ModelOptions,
  type ModelRequest,
  type ModelStreamEvent,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { testModelConnectivity } from "./workspace-generate-text.js";

function harness(
  outcome: "finish" | "error" | "unfinished" | "abort" | ModelStreamEvent[] = "finish",
  reasoningLevels = ["low", "high"],
) {
  const bindings: ModelOptions[] = [];
  const requests: ModelRequest[] = [];
  let invocation: ModelInvocationContext | undefined;
  const model = {
    providerId: "custom",
    modelId: "unregistered",
    properties: {},
    optionSpecs: {
      reasoningLevel: { values: reasoningLevels },
      maxOutputTokens: { max: 1024 },
      speed: { values: ["normal", "fast"] },
    },
    options: { reasoningLevel: "high", speed: "fast" },
    bind: (options: ModelOptions) => {
      bindings.push(options);
      return model;
    },
    streamText: (request: ModelRequest) => {
      requests.push(request);
      invocation = getCurrentModelInvocationContext();
      return (async function* (): AsyncIterable<ModelStreamEvent> {
        if (outcome === "abort") request.abortSignal?.throwIfAborted();
        if (outcome === "error") throw new Error("model stream failed");
        if (Array.isArray(outcome)) {
          yield* outcome;
        } else if (outcome === "finish") {
          yield { type: "text_delta", text: "hello" };
          yield {
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        }
      })();
    },
  } as unknown as Model;
  let ordinaryCalls = 0;
  const modelFactory = () => {
    ordinaryCalls += 1;
    throw new Error("strict shared factory");
  };
  const admission = {
    acquire: async () => ({ publish: () => undefined, release: () => undefined }),
  };
  const runtime = {
    config: {},
    modelFactory,
    modelRequestAdmission: admission,
    rootTraceContext: createRootTraceContext(),
    createModelStatusSink: () => undefined,
  } as unknown as AgentRuntimeInternal;
  return {
    runtime,
    model,
    bindings,
    requests,
    admission,
    modelFactory,
    invocation: () => invocation,
    ordinaryCalls: () => ordinaryCalls,
  };
}

test("temporary connectivity uses an invocation-local raw factory and keeps runtime admission and minimal probe", async () => {
  const h = harness();
  await testModelConnectivity.call(
    h.runtime,
    {
      selection: { providerId: "custom", modelId: "unregistered" },
    },
    { rawModelFactory: () => h.model },
  );
  assert.equal(h.ordinaryCalls(), 0);
  assert.equal(h.runtime.modelFactory, h.modelFactory);
  assert.deepEqual(h.bindings, [
    {
      reasoningLevel: "low",
      speed: "normal",
      maxOutputTokens: h.model.optionSpecs.maxOutputTokens.max,
    },
  ]);
  assert.deepEqual(h.requests[0]?.messages, [
    { role: "system", content: "You are LCode connectivity probe." },
    { role: "user", content: "hi" },
  ]);
  assert.equal(h.requests[0]?.tools, undefined);
  assert.equal(h.invocation()?.modelRequestAdmission, h.admission);
  assert.equal(h.invocation()?.modelRetryBudget, ModelRetryBudget.Default);
  assert.equal(h.invocation()?.modelRequestSessionType, "other");
  assert.equal(h.invocation()?.traceContext?.traceId, h.runtime.rootTraceContext.traceId);
});

test("caller cancellation does not remove the connectivity deadline", async (t) => {
  for (const source of ["deadline", "caller"] as const) {
    const h = harness();
    const caller = new AbortController();
    const deadline = new AbortController();
    const durations: number[] = [];
    const timeout = t.mock.method(AbortSignal, "timeout", (duration: number) => {
      durations.push(duration);
      return deadline.signal;
    });
    await testModelConnectivity.call(
      h.runtime,
      {
        selection: { providerId: "custom", modelId: "unregistered" },
      },
      { rawModelFactory: () => h.model, abortSignal: caller.signal },
    );
    assert.deepEqual(durations, [60_000]);
    const reason = new Error(source);
    (source === "deadline" ? deadline : caller).abort(reason);
    assert.equal(h.requests[0]?.abortSignal?.aborted, true);
    assert.equal(h.requests[0]?.abortSignal?.reason, reason);
    timeout.mock.restore();
  }
});

test("default core connectivity still calls the strict shared factory", async () => {
  const h = harness();
  await assert.rejects(
    testModelConnectivity.call(h.runtime, {
      selection: { providerId: "custom", modelId: "unregistered" },
    }),
    /strict shared factory/,
  );
  assert.equal(h.ordinaryCalls(), 1);
});

test("failed, unfinished and cancelled probes do not replace the shared factory", async () => {
  for (const outcome of ["error", "unfinished", "abort"] as const) {
    const h = harness(outcome);
    const controller = new AbortController();
    if (outcome === "abort") controller.abort(new DOMException("cancelled", "AbortError"));
    await assert.rejects(
      testModelConnectivity.call(
        h.runtime,
        {
          selection: { providerId: "custom", modelId: "unregistered" },
        },
        { rawModelFactory: () => h.model, abortSignal: controller.signal },
      ),
    );
    assert.equal(h.runtime.modelFactory, h.modelFactory);
    assert.equal(h.ordinaryCalls(), 0);
  }
});

test("connectivity rejects empty completions, usage-only and reasoning-only responses", async () => {
  const finish: ModelStreamEvent = {
    type: "finish",
    finishReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  };
  for (const events of [
    [finish],
    [{ ...finish, finishReason: "unknown" }],
    [{ type: "text_delta", text: " \n\t" }, finish],
    [{ type: "reasoning_delta", text: "internal reasoning" }, finish],
  ] satisfies ModelStreamEvent[][]) {
    const h = harness(events);
    await assert.rejects(
      testModelConnectivity.call(
        h.runtime,
        {
          selection: { providerId: "custom", modelId: "unregistered" },
        },
        { rawModelFactory: () => h.model },
      ),
      /未返回有效文本/,
    );
    assert.equal(h.runtime.modelFactory, h.modelFactory);
  }
});

test("connectivity requires successful completion even after receiving text", async () => {
  for (const finishReason of ["error", "length", "unknown", "tool-calls"]) {
    const h = harness([
      { type: "text_delta", text: "partial" },
      { type: "finish", finishReason, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
    ]);
    await assert.rejects(
      testModelConnectivity.call(
        h.runtime,
        {
          selection: { providerId: "custom", modelId: "unregistered" },
        },
        { rawModelFactory: () => h.model },
      ),
      /未正常完成/,
    );
  }
  const h = harness([
    { type: "text_delta", text: "hello" },
    { type: "error", error: new Error("original upstream failure") },
  ]);
  await assert.rejects(
    testModelConnectivity.call(
      h.runtime,
      {
        selection: { providerId: "custom", modelId: "unregistered" },
      },
      { rawModelFactory: () => h.model },
    ),
    /original upstream failure/,
  );
});

const missingParamMessage =
  "Unsupported value: 'none' is not supported with the 'fixture' model. Supported values are: 'low', 'high', and 'max'.";

function unsupportedReasoning(
  param: string | null = "reasoning.effort",
  responseStatus = 400,
  providerMessage = "Fixture rejected request",
) {
  return Object.assign(new Error(providerMessage), {
    isProviderBusinessError: true,
    providerCode: "unsupported_value",
    providerMessage,
    responseStatus,
    responseBodySummary: { error: { param } },
  });
}

const probeSelection = { selection: { providerId: "custom", modelId: "unregistered" } };

test("the compatibility retry is bounded and preserves the same request and deadline", async () => {
  const error = unsupportedReasoning();
  const h = harness([{ type: "error", error }], ["none", "low"]);
  await assert.rejects(
    testModelConnectivity.call(h.runtime, probeSelection, { rawModelFactory: () => h.model }),
    /Fixture rejected request/,
  );
  assert.deepEqual(
    h.bindings.map(({ reasoningLevel }) => reasoningLevel),
    ["none", "low"],
  );
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[0], h.requests[1]);
});

test("the same connectivity retry applies to a registered model with legacy reasoning options", async (t) => {
  const error = unsupportedReasoning(null, 422, missingParamMessage);
  const h = harness([{ type: "error", error }], ["disabled", "enabled"]);
  t.mock.method(h.runtime, "modelFactory", () => h.model);
  await assert.rejects(testModelConnectivity.call(h.runtime, probeSelection), /Unsupported value/);
  assert.deepEqual(
    h.bindings.map(({ reasoningLevel }) => reasoningLevel),
    ["disabled", "enabled"],
  );
});

test("an output limit measurement keeps the original reasoning binding", async () => {
  const error = unsupportedReasoning();
  const h = harness([{ type: "error", error }], ["disabled", "low"]);
  await assert.rejects(
    testModelConnectivity.call(h.runtime, probeSelection, {
      rawModelFactory: () => h.model,
      outputTokenProbe: { candidate: 512 },
    }),
    /Fixture rejected request/,
  );
  assert.equal(h.requests.length, 1);
});

test("unrelated errors, unavailable retry levels, and partial output do not retry", async () => {
  for (const [events, reasoningLevels] of [
    [[{ type: "error", error: unsupportedReasoning("max_output_tokens") }], ["disabled", "low"]],
    [
      [
        {
          type: "error",
          error: unsupportedReasoning("max_output_tokens", 400, missingParamMessage),
        },
      ],
      ["disabled", "enabled"],
    ],
    [
      [
        {
          type: "error",
          error: unsupportedReasoning(null, 400, missingParamMessage.replace("'max'", "'none'")),
        },
      ],
      ["disabled", "enabled"],
    ],
    [
      [{ type: "error", error: unsupportedReasoning("reasoning.effort", 401) }],
      ["disabled", "low"],
    ],
    [[{ type: "error", error: unsupportedReasoning() }], ["disabled", "high"]],
    [
      [
        { type: "text_delta", text: "partial" },
        { type: "error", error: unsupportedReasoning() },
      ],
      ["disabled", "low"],
    ],
  ] satisfies [ModelStreamEvent[], string[]][]) {
    const h = harness(events, reasoningLevels);
    await assert.rejects(
      testModelConnectivity.call(h.runtime, probeSelection, { rawModelFactory: () => h.model }),
      /Fixture rejected request|Unsupported value/,
    );
    assert.equal(h.requests.length, 1);
  }
});

test("caller cancellation between the rejection and retry prevents a second probe", async (t) => {
  const h = harness([], ["disabled", "low"]);
  const abort = new AbortController();
  const reason = new Error("caller stopped");
  const attempt = t.mock.method(h.model, "streamText", async function* () {
    const error = unsupportedReasoning();
    try {
      yield { type: "error" as const, error };
    } finally {
      abort.abort(reason);
    }
  });
  await assert.rejects(
    testModelConnectivity.call(h.runtime, probeSelection, {
      rawModelFactory: () => h.model,
      abortSignal: abort.signal,
    }),
    reason,
  );
  assert.equal(attempt.mock.callCount(), 1);
});
