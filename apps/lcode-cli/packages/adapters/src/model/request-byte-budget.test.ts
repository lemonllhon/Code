import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { createRequestByteBudgetFetch } from "./request-byte-budget.js";
import { classifyModelFailure } from "./failure-classifier.js";
import { ModelErrorCode } from "@lcode/contracts";
import { createNativeCompactionFetch, runNativeWire } from "./native-compaction-wire.js";

test("request budget counts UTF-8, leaves exact-boundary bodies intact and never retries overflow", async () => {
  let calls = 0;
  const fetch = createRequestByteBudgetFetch(async (_input, init) => {
    calls++;
    assert.equal(init?.body, "中中中中");
    return new Response("ok");
  }, 12);
  await fetch("https://fixture.invalid", { method: "POST", body: "中中中中" });
  await assert.rejects(
    fetch("https://fixture.invalid", { method: "POST", body: "中中中中a" }),
    (error: unknown) => {
      assert.equal(classifyModelFailure(error).code, ModelErrorCode.InvalidModelRequest);
      const wrapped = new APICallError({
        message: "SDK transport failed",
        url: "https://fixture.invalid",
        requestBodyValues: {},
        cause: error,
        isRetryable: true,
      });
      assert.equal(classifyModelFailure(wrapped).retryable, false);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("Request body streams are bounded and cancelled without reaching transport", async () => {
  let cancelled = false;
  const fetch = createRequestByteBudgetFetch(async () => {
    throw new Error("transport must not run");
  }, 12);
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(8));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request("https://fixture.invalid", {
    method: "POST",
    body,
    duplex: "half",
  } as RequestInit);
  await assert.rejects(fetch(request), /body limit/);
  assert.equal(cancelled, true);
});

test("ordinary Request replay preserves body, headers and abort", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetch = createRequestByteBudgetFetch(async (input) => {
    const request = input as Request;
    calls++;
    assert.equal(await request.text(), "small");
    assert.equal(request.headers.get("x-fixture"), "retained");
    return new Response("ok");
  }, 12);
  await fetch(
    new Request("https://fixture.invalid", {
      method: "POST",
      body: "small",
      headers: { "x-fixture": "retained" },
    }),
  );
  controller.abort();
  await assert.rejects(
    fetch(
      new Request("https://fixture.invalid", {
        method: "POST",
        body: "small",
        signal: controller.signal,
      }),
    ),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});

test("native continuation is checked after opaque window expansion", async () => {
  let calls = 0;
  const fetch = createNativeCompactionFetch(
    createRequestByteBudgetFetch(async () => {
      calls++;
      return new Response("ok");
    }, 256),
  );
  await assert.rejects(
    runNativeWire(
      {
        continuation: {
          marker: "marker",
          window: {
            protocol: "openai-responses",
            version: 1,
            modelId: "fixture",
            scopeKey: "a".repeat(64),
            requestShapeHash: "b".repeat(64),
            payload: JSON.stringify([{ type: "compaction", encrypted_content: "x".repeat(300) }]),
          },
        },
      },
      () =>
        fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          body: JSON.stringify({ model: "fixture", input: [{ role: "user", content: "marker" }] }),
        }),
    ),
    /body limit/,
  );
  assert.equal(calls, 0);
});
