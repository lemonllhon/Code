import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelErrorCode,
  ModelRetryBudget,
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type Model,
  type ModelInvocationContext,
  type NativeCompactionCapability,
} from "@lcode/contracts";
import { withNativeCompaction } from "./native-compaction-model.js";
import {
  contextAccessKinds,
  contextAdapterFixture,
  contextProtocols,
} from "./native-compaction-context.fixture.js";

const request = { messages: [{ role: "user" as const, content: "fixture" }] };
for (const protocol of contextProtocols)
  for (const access of contextAccessKinds)
    for (const operation of ["generate", "stream"] as const)
      test(`${protocol} ${access} ${operation}: wrapped Runner retains auth, admission and lifecycle`, async (t) => {
        const fixture = contextAdapterFixture({ protocol, access });
        t.after(fixture.close);
        let text = "";
        if (operation === "generate") {
          text = (
            await runWithModelInvocationContext(fixture.context, () =>
              fixture.model.generateText(request),
            )
          ).text;
        } else {
          const stream = runWithModelInvocationContext(fixture.context, () =>
            fixture.model.streamText(request),
          );
          assert.equal(fixture.counts.sdk, 0, "the stream remains lazy");
          await Promise.resolve();
          for await (const event of stream) if (event.type === "text_delta") text += event.text;
        }
        assert.equal(text, "fixture");
        assert.equal(fixture.counts.sdk, 1);
        assert.equal(fixture.counts.auth, fixture.rawType === "api-key" && !fixture.bound ? 0 : 1);
        assert.equal(fixture.counts.admitted, 1);
        assert.equal(fixture.counts.released, 1);
        assert.ok(fixture.events.some((event) => event.type === "model_request_started"));
        assert.ok(fixture.events.some((event) => event.type === "model_request_completed"));
        assert.ok(
          fixture.events.every((event) => event.traceId === fixture.context.traceContext!.traceId),
        );
        assert.equal(fixture.order[0], "admit");
        assert.equal(fixture.order.at(-1), "release");
      });

for (const status of ["unknown", "unsupported", "supported"] as const)
  test(`${status} native capability preserves every invocation field and bound cancellation signal`, async () => {
    const controller = new AbortController();
    const context: ModelInvocationContext = {
      metadata: { fixture: true },
      modelCall: { operation: "context_compaction" },
      traceContext: {} as NonNullable<ModelInvocationContext["traceContext"]>,
      statusSink: { publish() {} },
      modelRequestAdmission: {
        async acquire() {
          throw new Error("unused");
        },
      },
      modelRetryBudget: ModelRetryBudget.SingleAttempt,
      shouldYieldRetryToFailover: () => false,
      retryAttemptOffset: 2,
      streamRecovery: {} as NonNullable<ModelInvocationContext["streamRecovery"]>,
      refreshRuntimeHeadersBeforeAttempt: async () => ({
        headersApplied: true,
        requestAuth: { apiKey: "synthetic" },
      }),
    };
    const model = {
      providerId: "fixture",
      modelId: "fixture",
      options: {},
      properties: {},
      optionSpecs: {},
      bind() {
        return this;
      },
      streamText(input: { abortSignal?: AbortSignal }) {
        assert.equal(getCurrentModelInvocationContext(), context);
        assert.equal(input.abortSignal, controller.signal);
        return (async function* () {
          yield { type: "text_delta" as const, text: "fixture" };
        })();
      },
    } as unknown as Model;
    const capability = {
      status,
      protocol: "openai-responses",
      scopeKey: "fixture",
      reason: "fixture",
    } as NativeCompactionCapability;
    const decorated = withNativeCompaction(model, capability).bind({});
    const stream = runWithModelInvocationContext(context, () =>
      decorated.streamText({ ...request, abortSignal: controller.signal }),
    );
    for await (const _event of stream) {
      /* Consume outside the originating invocation. */
    }
    assert.equal(getCurrentModelInvocationContext(), undefined);
  });

test("concurrent account streams retain separate request ownership after the caller has returned", async (t) => {
  const fixtures = [
    contextAdapterFixture({ marker: "first" }),
    contextAdapterFixture({ marker: "second" }),
  ];
  fixtures.forEach((fixture) => t.after(fixture.close));
  const streams = fixtures.map((fixture) =>
    runWithModelInvocationContext(fixture.context, () => fixture.model.streamText(request)),
  );
  await Promise.all(
    streams.map(async (stream, index) => {
      let text = "";
      for await (const event of stream) if (event.type === "text_delta") text += event.text;
      assert.equal(text, index === 0 ? "first" : "second");
    }),
  );
  for (const fixture of fixtures) {
    assert.equal(fixture.counts.auth, 1);
    assert.equal(fixture.counts.released, 1);
    assert.ok(
      fixture.events.every((event) => event.sessionId === fixture.context.traceContext!.sessionId),
    );
  }
});

for (const mode of ["early_return", "cancel", "failure"] as const)
  test(`wrapped Runner ${mode} releases the original admission`, async (t) => {
    let closed = 0;
    const controller = new AbortController();
    const fixture = contextAdapterFixture({
      chunks: async function* () {
        try {
          yield { type: "text-delta", id: "text", text: "partial" };
          if (mode === "failure") throw new Error("fixture terminal failure");
          controller.signal.throwIfAborted();
        } finally {
          closed++;
        }
      },
    });
    t.after(fixture.close);
    const consume = async () => {
      const stream = runWithModelInvocationContext(fixture.context, () =>
        fixture.model.streamText({ ...request, abortSignal: controller.signal }),
      );
      for await (const event of stream) {
        if (event.type !== "text_delta") continue;
        if (mode === "early_return") break;
        if (mode === "cancel") controller.abort(new Error("fixture cancel"));
      }
    };
    if (mode === "early_return") await consume();
    else await assert.rejects(consume());
    assert.equal(fixture.counts.sdk, 1);
    assert.equal(fixture.counts.admitted, 1);
    assert.equal(fixture.counts.released, 1);
    // 普通 main 主动早停沿用原清理语义；取消和模型失败必须关闭 provider 迭代器。
    if (mode !== "early_return") assert.equal(closed, 1);
  });

test("single-attempt budget survives the wrapper and default retry still refreshes auth per attempt", async (t) => {
  for (const budget of [ModelRetryBudget.SingleAttempt, ModelRetryBudget.Default]) {
    const fixture = contextAdapterFixture({
      chunks: () => ({
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<unknown>> {
              throw Object.assign(new Error("fixture overloaded"), { statusCode: 503 });
            },
          };
        },
      }),
    });
    t.after(fixture.close);
    fixture.context.modelRetryBudget = budget;
    await assert.rejects(async () => {
      for await (const _event of runWithModelInvocationContext(fixture.context, () =>
        fixture.model.streamText(request),
      )) {
        /* drain */
      }
    });
    const attempts = budget === ModelRetryBudget.SingleAttempt ? 1 : 2;
    assert.equal(fixture.counts.sdk, attempts);
    assert.equal(fixture.counts.auth, attempts);
    assert.equal(fixture.counts.admitted, attempts);
    assert.equal(fixture.counts.released, attempts);
  }
});

test("missing bound account auth remains fail-closed without reaching the mock provider", async (t) => {
  const fixture = contextAdapterFixture({ access: "oauth-bound", authAvailable: false });
  t.after(fixture.close);
  await assert.rejects(
    async () => {
      for await (const _event of runWithModelInvocationContext(fixture.context, () =>
        fixture.model.streamText(request),
      )) {
        /* drain */
      }
    },
    (error: unknown) =>
      (error as { code?: unknown }).code === ModelErrorCode.ModelRequestAuthMissing,
  );
  assert.equal(fixture.counts.sdk, 0);
  assert.equal(fixture.counts.auth, 1);
  assert.equal(fixture.counts.admitted, fixture.counts.released);
});
