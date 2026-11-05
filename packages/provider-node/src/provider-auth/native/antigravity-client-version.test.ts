import assert from "node:assert/strict";
import test from "node:test";
import { AntigravityClientVersion } from "./antigravity-client-version.js";
import { GoogleAuthDriver } from "./google.js";
import type { AuthGrant } from "../driver.js";

test("version cache refreshes after six hours and retains the last successful value on failure", async () => {
  let now = 0,
    requests = 0;
  const driver = new AntigravityClientVersion(
    async () => {
      requests++;
      return requests === 1
        ? new Response("version: 2.29.7\n")
        : requests === 2
          ? new Response("unavailable", { status: 503 })
          : new Response('version: "2.30.1"\n');
    },
    new AbortController().signal,
    () => now,
  );
  const signal = new AbortController().signal;
  assert.equal(await driver.read(signal), "2.29.7");
  now += 6 * 3600000 - 1;
  assert.equal(await driver.read(signal), "2.29.7");
  assert.equal(requests, 1);
  now++;
  assert.equal(await driver.read(signal), "2.29.7");
  now += 299999;
  assert.equal(await driver.read(signal), "2.29.7");
  assert.equal(requests, 2);
  now++;
  assert.equal(await driver.read(signal), "2.30.1");
  assert.equal(requests, 3);
});

for (const body of [
  "version: unexpected\n",
  "version: 2.29.7 injected\n",
  "version: 2.29.7\n" + "x".repeat(65536),
])
  test("invalid or oversized public manifest uses a bounded compatibility fallback", async () => {
    const version = new AntigravityClientVersion(
      async () => new Response(body),
      new AbortController().signal,
    );
    assert.equal(await version.read(new AbortController().signal), "2.29.0");
  });

test("caller cancellation does not poison shared version discovery", async () => {
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const lifetime = new AbortController(),
    cancelled = new AbortController();
  let calls = 0;
  const version = new AntigravityClientVersion(async (_input, init) => {
    calls++;
    entered.resolve();
    await gate.promise;
    assert.equal(init?.signal?.aborted, false);
    return new Response("version: 2.30.1\n");
  }, lifetime.signal);
  const first = version.read(cancelled.signal);
  const rejected = assert.rejects(first, { name: "AbortError" });
  await entered.promise;
  const second = version.read(lifetime.signal);
  cancelled.abort();
  await rejected;
  gate.resolve();
  assert.equal(await second, "2.30.1");
  assert.equal(calls, 1);
});

test(
  "a stalled oversized manifest cancellation cannot hold version fallback beyond the discovery deadline",
  { timeout: 8000 },
  async () => {
    const gate = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(65537));
      },
      cancel() {
        return gate.promise;
      },
    });
    const version = new AntigravityClientVersion(
      async () => new Response(body),
      new AbortController().signal,
    );
    try {
      assert.equal(await version.read(AbortSignal.timeout(7000)), "2.29.0");
    } finally {
      gate.resolve();
    }
  },
);

test("dispose cancels manifest discovery and prevents subsequent account requests", async () => {
  const entered = Promise.withResolvers<void>();
  let signal: AbortSignal | null | undefined;
  let business = 0;
  const driver = new GoogleAuthDriver("antigravity", async (input, init) => {
    if (String(input).includes("models.dev")) return Response.json({});
    if (String(input).endsWith(".yml")) {
      signal = init?.signal;
      entered.resolve();
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal?.reason), { once: true }),
      );
    }
    business++;
    return Response.json({});
  });
  const grant: AuthGrant = {
    type: "oauth",
    access: "fixture",
    expires: Date.now() + 3600000,
    projectId: "fixture",
    projectReady: true,
  };
  const operation = driver.models({ read: async () => grant, write: async () => {} });
  const rejected = assert.rejects(operation, { name: "AbortError" });
  await entered.promise;
  await driver.dispose();
  await rejected;
  assert.equal(signal?.aborted, true);
  assert.equal(business, 0);
});

test("Gemini keeps its independent CLI headers without consulting the Hub updater", async () => {
  const paths: string[] = [];
  const driver = new GoogleAuthDriver("gemini", async (input, init) => {
    paths.push(String(input));
    assert.match(new Headers(init?.headers).get("user-agent") || "", /^GeminiCLI\//);
    return Response.json({ buckets: [] });
  });
  try {
    await driver.quota({
      read: async () => ({
        type: "oauth",
        access: "fixture",
        expires: Date.now() + 3600000,
        projectId: "fixture",
        projectReady: true,
      }),
      write: async () => {},
    });
    assert.equal(paths.length, 2);
    assert.ok(paths.every((p) => p.startsWith("https://cloudcode-pa.googleapis.com/")));
  } finally {
    await driver.dispose();
  }
});
