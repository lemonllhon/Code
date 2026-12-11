import assert from "node:assert/strict";
import test from "node:test";
import { getCurrentModelInvocationContext } from "@lcode/contracts";
import { harness } from "./project-memory-extraction.test-support.js";

function rejection(param: string | null) {
  return Object.assign(new Error("model rejected parameter"), {
    isProviderBusinessError: true,
    responseStatus: 400,
    providerCode: "unsupported_value",
    providerMessage:
      "Unsupported value: 'none' is not supported with the 'fixture' model. Supported values are: 'low', 'high', and 'max'.",
    responseBodySummary: { error: { param } },
  });
}

for (const rejectedAt of [0, 1, 2]) {
  test(`extraction keeps the bound choice and recovers the rejected phase (${rejectedAt})`, async () => {
    const h = harness();
    const level = rejectedAt === 1 ? "disabled" : "high";
    h.model.options.reasoningLevel = level;
    const defaults: boolean[] = [];
    h.onModel((request) => {
      assert.equal(request.options?.reasoningLevel, level);
      defaults.push(getCurrentModelInvocationContext()?.omitReasoningOptionMap === true);
      if (defaults.length === rejectedAt)
        throw rejection(rejectedAt === 1 ? null : "reasoning.effort");
    });
    h.schedule();
    await h.drain();
    assert.deepEqual(h.outcomes, ["completed"]);
    assert.deepEqual(
      defaults,
      [
        [false, false],
        [false, true, true],
        [false, false, true],
      ][rejectedAt],
    );
    if (rejectedAt) {
      const original = h.requests[rejectedAt - 1]!;
      const retry = h.requests[rejectedAt]!;
      assert.equal(original.messages, retry.messages);
      assert.equal(original.abortSignal, retry.abortSignal);
      assert.deepEqual(original.options, retry.options);
    }
    assert.equal(h.applied.length, 1);
    assert.equal(h.runtime.memoryExtractionScheduler?.getCursor(), h.boundary);
    assert.equal(h.model.options.reasoningLevel, level);
  });
}

for (const param of ["reasoning_effort", "service_tier"]) {
  test(`a persistent rejection of ${param} preserves the evidence boundary`, async () => {
    const h = harness();
    h.onModel(() => {
      throw rejection(param);
    });
    h.schedule();
    await h.drain();
    assert.equal(h.requests.length, param === "reasoning_effort" ? 2 : 1);
    assert.deepEqual(h.outcomes, ["failed"]);
    assert.equal(h.applied.length, 0);
    assert.equal(h.runtime.memoryExtractionScheduler?.getCursor(), undefined);
  });
}

test("cancelling during a provider rejection never starts a fallback request", async () => {
  const h = harness();
  h.onModel(() => {
    h.runtime.memoryExtractionScheduler!.shutdown();
    throw rejection("reasoning_effort");
  });
  h.schedule();
  await h.drain();
  assert.equal(h.requests.length, 1);
  assert.equal(h.applied.length, 0);
  assert.equal(h.runtime.memoryExtractionScheduler?.getCursor(), undefined);
});

test("a gateway can reject an explicit effort without supplying a business code", async () => {
  const h = harness();
  h.model.options.reasoningLevel = "high";
  h.onModel(() => {
    if (h.requests.length === 1) {
      throw new Error("adapter request failed", {
        cause: Object.assign(new Error("invalid request"), {
          statusCode: 422,
          data: { error: { param: "output_config.effort", code: null } },
        }),
      });
    }
  });
  h.schedule();
  await h.drain();
  assert.deepEqual(h.outcomes, ["completed"]);
  assert.equal(h.requests.length, 3);
  assert.equal(h.applied.length, 1);
});
