import assert from "node:assert/strict";
import test from "node:test";
import { json, requireGrant, ProviderRequestError } from "./common.js";

test("bounded native errors preserve allowlisted protocol codes without private payloads", async () => {
  await assert.rejects(
    json(
      async () =>
        Response.json(
          { error: { code: 400, status: "INVALID_ARGUMENT", message: "fixture-private" } },
          { status: 400 },
        ),
      "https://fixture.invalid",
    ),
    (error: unknown) =>
      error instanceof ProviderRequestError &&
      error.status === 400 &&
      error.code === "INVALID_ARGUMENT" &&
      !error.message.includes("fixture-private"),
  );
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(65537));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    json(async () => new Response(body, { status: 400 }), "https://fixture.invalid"),
    (error: unknown) => error instanceof ProviderRequestError && error.code === "",
  );
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test("native IO never sends a pre-aborted request and rejects a late credential read", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    json(
      async () => {
        calls++;
        return Response.json({});
      },
      "https://example.test",
      { signal: controller.signal },
    ),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
  const late = new AbortController();
  await assert.rejects(
    requireGrant({
      signal: late.signal,
      read: async () => {
        late.abort();
        return { type: "oauth" };
      },
      write: async () => {},
    }),
    { name: "AbortError" },
  );
});

test("native JSON cannot publish payload whose caller cancels during parsing", async () => {
  const controller = new AbortController();
  await assert.rejects(
    json(
      async () =>
        ({
          ok: true,
          json: async () => {
            controller.abort();
            return { access_token: "late" };
          },
        }) as Response,
      "https://example.test",
      { signal: controller.signal },
    ),
    { name: "AbortError" },
  );
});
