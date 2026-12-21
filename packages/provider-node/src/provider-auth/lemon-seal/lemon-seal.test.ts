import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDriverContext, AuthGrant, AuthMethod } from "../driver.js";
import { resolveLemonSealBinaryPath } from "./binary-resolver.js";
import { createLemonSealedAuthDriver } from "./index.js";

const VIRTUAL_BASE = "https://lemon.lcode.invalid/v1";
const LEGACY_BASE = "https://codex-cloud-backend.chatgpt.com/v1";

export function createTestContext(overrides: Partial<AuthDriverContext> = {}): AuthDriverContext {
  return {
    connectionId: "conn-test",
    requestSessionKey: "sess-1",
    requestWorkspaceKey: "ws-1",
    async read(): Promise<AuthGrant | null> {
      return { type: "oauth", access: "tok-secret-123", accountId: "acct_demo_01" };
    },
    async write(): Promise<void> {},
    ...overrides,
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isPidAlive(pid);
}

export function createSealedFixture(
  handler: (
    op: string,
    request: Record<string, unknown>,
    init: RequestInit,
  ) => unknown | Promise<unknown> = () => undefined,
) {
  const rpcCalls: {
    url: string;
    op: string;
    request: Record<string, unknown>;
    headers: Record<string, string>;
  }[] = [];
  const authorizations: string[] = [];

  const oauth = {
    codex: {
      async methods(): Promise<readonly AuthMethod[]> {
        return (["browser", "device", "local", "import"] as const).map((id) => ({
          id,
          label: id,
          type: "oauth" as const,
        }));
      },
      async authorize(method: string) {
        authorizations.push(method);
        return {
          method: "auto" as const,
          complete: async (): Promise<AuthGrant> => ({ type: "oauth", access: "ok" }),
        };
      },
      async fresh(ctx: AuthDriverContext) {
        ctx.signal?.throwIfAborted();
        return {
          type: "oauth" as const,
          access: "fixture-jwt-token",
          accountId: "acct_fixture_99",
          identityKey: "id_fixture_99",
          isFedramp: true,
        };
      },
    },
  };

  const mockFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(init.redirect, "error");
    init.signal?.throwIfAborted();

    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });

    if (url.includes("/backend-api/codex/images/")) {
      const parsed = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      rpcCalls.push({ url, op: "DirectImages", request: parsed, headers });
      const custom = await handler("DirectImages", parsed, init);
      if (custom instanceof Response) return custom;
      return Response.json(
        custom ?? {
          created: 1700000000,
          data: [{ b64_json: Buffer.from("PNGDATA").toString("base64") }],
        },
      );
    }

    assert.equal(url, "https://codex-cloud-backend.chatgpt.com/grpc");
    const envelope = JSON.parse(String(init.body ?? "{}")) as {
      method: string;
      request: Record<string, unknown>;
    };
    assert.match(envelope.method, /^\/oaiproto\.codex_app_server_backend\./u);
    const op = envelope.method.split("/").at(-1)!;
    rpcCalls.push({ url, op, request: envelope.request, headers });

    const result = await handler(op, envelope.request, init);
    if (result instanceof Response) return result;

    if (op === "Attach") {
      const events = (result as unknown[] | undefined) ?? [
        {
          result: {
            notification: {
              itemAgentMessageDelta: { params: { delta: "sealed-hello", turnId: "turn-1" } },
            },
          },
        },
        {
          result: {
            notification: {
              turnCompleted: {
                params: { turn: { id: "turn-1", status: "TURN_STATUS_COMPLETED" } },
              },
            },
          },
        },
      ];
      const ndjson = events.map((e) => `${JSON.stringify(e)}\n`).join("");
      return new Response(ndjson, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    if (op === "Prewarm") {
      return Response.json({ thread: { id: `th-${rpcCalls.length}` } });
    }
    if (op === "AddUserMessage") {
      return Response.json({ turn: { id: "turn-1" } });
    }
    return Response.json(result ?? {});
  };

  return { oauth, mockFetch, rpcCalls, authorizations };
}

test("methods and authorize stay zero-spawn; models lazily boots native seal and dispose reclaims process", async () => {
  const binary = resolveLemonSealBinaryPath();
  assert.ok(binary, "expected compiled release lcode-lemon-seal binary");

  const { oauth, mockFetch, authorizations } = createSealedFixture((op) =>
    op === "ListModels"
      ? {
          data: {
            values: [
              {
                id: "gpt-6.2-sol",
                displayName: "GPT-6.2-Sol",
                contextWindow: 500000,
                maxContextWindow: 872000,
                supportedReasoningEfforts: { values: [{ reasoningEffort: "max" }] },
                serviceTiers: { values: ["fast"] },
              },
            ],
          },
        }
      : {},
  );

  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const methods = await driver.methods();
    assert.deepEqual(
      methods.map((m) => m.id),
      ["browser", "device"],
    );
    assert.equal(driver.sealPid, undefined, "methods() must not spawn lcode-lemon-seal");

    await driver.authorize("browser", {}, new AbortController().signal);
    await assert.rejects(driver.authorize("local", {}, new AbortController().signal));
    assert.deepEqual(authorizations, ["browser"]);
    assert.equal(driver.sealPid, undefined, "authorize() must not spawn lcode-lemon-seal");

    const models = await driver.models(createTestContext());
    const pid = driver.sealPid;
    assert.ok(typeof pid === "number" && pid > 0, "models() must lazily spawn lcode-lemon-seal");
    assert.equal(isPidAlive(pid), true);

    const row = models.find((m) => m.id === "gpt-6.2-sol");
    assert.ok(row);
    assert.equal(row.baseURL, VIRTUAL_BASE, "public baseURL must be virtualized");
    assert.equal(row.maxContextWindow, 872000);
  } finally {
    const pid = driver.sealPid;
    await driver.dispose?.();
    if (pid) {
      assert.equal(await waitForPidExit(pid), true, "lcode-lemon-seal must exit after dispose()");
    }
  }
});

test("sealed runtime expands ASB headers, services, concurrent tool continuations, quota, and direct images", async () => {
  let attachTurnCount = 0;
  const { oauth, mockFetch, rpcCalls } = createSealedFixture((op) => {
    if (op === "ReadAccountRateLimits") {
      return {
        rateLimits: {
          planType: "PLAN_TYPE_PRO",
          primary: { windowDurationMins: 300, usedPercent: 12, resetsAt: 1900000000 },
        },
      };
    }
    if (op === "Attach") {
      attachTurnCount += 1;
      if (attachTurnCount === 1) {
        return [
          {
            result: {
              serverRequest: {
                itemToolCall: {
                  id: { string: "srv-req-1" },
                  params: {
                    turnId: "turn-1",
                    callId: "call_abc",
                    tool: "local_lookup",
                    arguments: '{"q":"status"}',
                  },
                },
              },
            },
          },
        ];
      }
      return [
        {
          result: {
            notification: {
              itemAgentMessageDelta: { params: { delta: "done-after-tool", turnId: "turn-1" } },
            },
          },
        },
        {
          result: {
            notification: {
              turnCompleted: {
                params: { turn: { id: "turn-1", status: "TURN_STATUS_COMPLETED" } },
              },
            },
          },
        },
      ];
    }
    return undefined;
  });

  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const ctx = createTestContext();
    let idleFired = 0;
    driver.onToolContinuationIdle?.(() => {
      idleFired += 1;
    });

    const quota = (await driver.quota?.(ctx)) as { plan: string };
    assert.equal(quota.plan, "Pro");
    const rateCall = rpcCalls.find((c) => c.op === "ReadAccountRateLimits");
    assert.ok(rateCall);
    assert.equal(rateCall.headers["authorization"], "Bearer fixture-jwt-token");
    assert.equal(rateCall.headers["x-openai-product-sku"], "codex");
    assert.equal(rateCall.headers["originator"], "LCode");
    assert.equal(rateCall.headers["chatgpt-account-id"], "acct_fixture_99");
    assert.equal(rateCall.headers["x-openai-fedramp"], "true");
    assert.equal(rateCall.headers["x-s-t"], undefined, "internal token header must be stripped");

    const badOriginRes = await driver.fetch(
      new Request("https://evil.example.com/v1/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.2-sol", input: "hi" }),
      }),
      ctx,
    );
    assert.equal(badOriginRes.status, 400);

    const badSvcRes = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "x-codex-aeon-service": "unknown_svc" },
        body: JSON.stringify({ model: "gpt-6.2-sol", input: "hi" }),
      }),
      ctx,
    );
    assert.equal(badSvcRes.status, 400);

    const turn1Res = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "x-codex-aeon-service": "orbit_cca_web" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          stream: true,
          tools: [{ type: "function", name: "local_lookup", parameters: { type: "object" } }],
          input: [{ role: "user", content: "check status" }],
        }),
      }),
      ctx,
    );
    assert.equal(turn1Res.status, 200);
    const turn1Text = await turn1Res.text();
    assert.match(turn1Text, /call_abc/u);
    assert.doesNotMatch(turn1Text, /codex-cloud-backend|orbit_cca/u);

    const prewarmCall = rpcCalls.find((c) => c.op === "Prewarm");
    assert.ok(prewarmCall);
    assert.equal(prewarmCall.request.serviceName, "orbit_cca_web");
    assert.equal(driver.hasActiveToolContinuation?.(), true);

    const completedMatch = /"response":\{"id":"(resp_[^"]+)"/u.exec(turn1Text);
    assert.ok(completedMatch, `expected response id in SSE: ${turn1Text}`);
    const responseId = completedMatch[1]!;

    const turn2Res = await driver.fetch(
      new Request(`${LEGACY_BASE}/responses`, {
        method: "POST",
        headers: { "x-codex-aeon-service": "orbit_cca_web" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          stream: true,
          previous_response_id: responseId,
          input: [{ type: "function_call_output", call_id: "call_abc", output: '{"ok":true}' }],
        }),
      }),
      ctx,
    );
    assert.equal(turn2Res.status, 200);
    const turn2Text = await turn2Res.text();
    assert.match(turn2Text, /done-after-tool/u);
    assert.ok(rpcCalls.some((c) => c.op === "RespondServerRequest"));
    assert.equal(driver.hasActiveToolContinuation?.(), false);
    assert.ok(idleFired >= 1, "expected tool continuation idle notification");

    const imgRes = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/images/generations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2", prompt: "a cat" }),
      }),
      ctx,
    );
    assert.equal(imgRes.status, 200);
    const imgJson = (await imgRes.json()) as { data: { b64_json: string }[] };
    assert.equal(imgJson.data.length, 1);
    const imgCall = rpcCalls.find((c) => c.op === "DirectImages");
    assert.ok(imgCall);
    assert.equal(imgCall.url, "https://chatgpt.com/backend-api/codex/images/generations");
  } finally {
    await driver.dispose?.();
  }
});

test("sealed driver completes sibling session concurrently while another session stalls or fails with request-scoped 502", async () => {
  const sessionAPrewarmEntered = Promise.withResolvers<void>();
  const releaseSessionAFailure = Promise.withResolvers<void>();
  let prewarmIndex = 0;

  const { oauth, mockFetch } = createSealedFixture(async (op) => {
    if (op === "Prewarm") {
      prewarmIndex += 1;
      if (prewarmIndex === 1) {
        sessionAPrewarmEntered.resolve();
        await releaseSessionAFailure.promise;
        return Response.json({ message: "upstream session-local fault" }, { status: 502 });
      }
      return Response.json({ thread: { id: "th-fast-b" } });
    }
    return undefined;
  });

  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  assert.equal(driver.concurrentAccountRequests, true);
  try {
    const reqA = driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-sol", stream: true, input: "slow session A" }),
      }),
      createTestContext({ requestSessionKey: "sess-slow-a" }),
    );
    await sessionAPrewarmEntered.promise;

    // 会话 A 仍阻塞在 Prewarm 阶段时，会话 B 必须能立即并发完成整个建链与流式推理
    const resB = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-sol", stream: true, input: "fast session B" }),
      }),
      createTestContext({ requestSessionKey: "sess-fast-b" }),
    );
    assert.equal(resB.status, 200);
    assert.match(await resB.text(), /sealed-hello/u);

    releaseSessionAFailure.resolve();
    const resA = await reqA;
    assert.equal(resA.status, 502);
    assert.equal(resA.headers.get("x-lcode-rate-limit-scope"), "request");
  } finally {
    releaseSessionAFailure.resolve();
    await driver.dispose?.();
  }
});

test("sealed driver recovers HTTP 400 thread-not-found on Resume and emits error.code=continuation_conflict on 409", async () => {
  let resumeFailedOnce = false;
  const { oauth, mockFetch, rpcCalls } = createSealedFixture((op, req) => {
    if (op === "Resume" && !resumeFailedOnce) {
      resumeFailedOnce = true;
      return Response.json(
        { message: `thread not found: ${String(req.threadId ?? "")}` },
        { status: 400 },
      );
    }
    return undefined;
  });

  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const ctx = createTestContext();
    const first = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-sol", input: "first turn" }),
      }),
      ctx,
    );
    assert.equal(first.status, 200);
    await first.text();

    const second = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          input: [
            { role: "user", content: "first turn" },
            { role: "assistant", content: "sealed-hello" },
            { role: "user", content: "second turn" },
          ],
        }),
      }),
      ctx,
    );
    assert.equal(second.status, 200);
    assert.match(await second.text(), /sealed-hello/u);
    assert.equal(rpcCalls.filter((c) => c.op === "Resume").length, 1);
    assert.equal(rpcCalls.filter((c) => c.op === "Prewarm").length, 2);

    const conflict = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          input: [{ type: "function_call_output", call_id: "unknown_call", output: "ok" }],
        }),
      }),
      ctx,
    );
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers.get("x-lcode-driver-error-code"), "continuation_conflict");
    const body = (await conflict.json()) as { error?: { code?: string } };
    assert.equal(body.error?.code, "continuation_conflict");
  } finally {
    await driver.dispose?.();
  }
});

test("sealed driver observes the accepted turn after rpc#5 loses the thread, without resubmission", async () => {
  let n = 0;
  const { oauth, mockFetch, rpcCalls } = createSealedFixture((op) => {
    if (op !== "Attach") return;
    if (++n === 1) return [];
    if (n === 2) return Response.json({ message: "unknown thread: th-1" }, { status: 400 });
  });
  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const response = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-sol", input: "observe", stream: true }),
      }),
      createTestContext(),
    );
    const body = await response.text();
    assert.match(body, /sealed-hello/u);
    assert.match(body, /response\.completed/u);
    assert.deepEqual(
      rpcCalls.map((call) => call.op),
      ["Prewarm", "Attach", "AddUserMessage", "Attach", "Resume", "Attach"],
    );
  } finally {
    await driver.dispose?.();
  }
});

test("sealed driver preserves active tool turn on PRE_SEND connect timeout and resumes cleanly on retry", () =>
  verifySealedToolAck("pre-send"));
test("sealed driver rejects an uncertain tool acknowledgement without a second write", () =>
  verifySealedToolAck("unconfirmed"));

async function verifySealedToolAck(stage: "pre-send" | "unconfirmed") {
  let attachCount = 0;
  let respondCount = 0;
  const { oauth, mockFetch, rpcCalls } = createSealedFixture((op) => {
    if (op === "Attach") {
      attachCount += 1;
      if (attachCount === 1) {
        return [
          {
            result: {
              serverRequest: {
                itemToolCall: {
                  id: { string: "sreq-pre-send" },
                  params: {
                    callId: "call_ps",
                    turnId: "turn-1",
                    tool: "local_lookup",
                    arguments: "{}",
                  },
                },
              },
            },
          },
        ];
      }
      return [
        {
          result: {
            notification: {
              itemAgentMessageDelta: {
                params: { delta: "resumed-after-presend", turnId: "turn-1" },
              },
            },
          },
        },
        {
          result: {
            notification: {
              turnCompleted: {
                params: { turn: { id: "turn-1", status: "TURN_STATUS_COMPLETED" } },
              },
            },
          },
        },
      ];
    }
    if (op === "RespondServerRequest") {
      respondCount += 1;
      if (respondCount === 1) {
        throw new Error(
          stage === "pre-send" ? "PRE_SEND: timeout: connect" : "io: unexpected end of file",
        );
      }
    }
    return undefined;
  });

  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const ctx = createTestContext({ requestSessionKey: "sess-presend" });
    const turn1 = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          stream: true,
          tools: [{ type: "function", name: "local_lookup", parameters: { type: "object" } }],
          input: [{ role: "user", content: "run lookup" }],
        }),
      }),
      ctx,
    );
    assert.equal(turn1.status, 200);
    const turn1Text = await turn1.text();
    const responseId = /"response":\{"id":"(resp_[^"]+)"/u.exec(turn1Text)?.[1];
    assert.ok(responseId);

    const payload = JSON.stringify({
      model: "gpt-6.2-sol",
      stream: true,
      previous_response_id: responseId,
      input: [{ type: "function_call_output", call_id: "call_ps", output: '{"ok":true}' }],
    });
    const failed = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
      ctx,
    );
    assert.equal(failed.status, stage === "pre-send" ? 502 : 409);
    assert.equal(driver.hasActiveToolContinuation?.(), true);

    const resumed = await driver.fetch(
      new Request(`${VIRTUAL_BASE}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
      ctx,
    );
    if (stage === "unconfirmed") {
      assert.equal(resumed.status, 409);
      for (const response of [failed, resumed]) {
        const body = (await response.json()) as { error: { code: string } };
        assert.equal(body.error.code, "tool_ack_unconfirmed_transport");
      }
      assert.equal(rpcCalls.filter((c) => c.op === "RespondServerRequest").length, 1);
      assert.equal(rpcCalls.filter((c) => c.op === "AddUserMessage").length, 1);
      return;
    }
    assert.equal(resumed.status, 200);
    assert.match(await resumed.text(), /resumed-after-presend/u);
    assert.equal(rpcCalls.filter((c) => c.op === "AddUserMessage").length, 1);
    assert.equal(rpcCalls.filter((c) => c.op === "RespondServerRequest").length, 2);
    assert.equal(driver.hasActiveToolContinuation?.(), false);
  } finally {
    await driver.dispose?.();
  }
}
