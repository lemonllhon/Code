import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { prepareLCodeCredentialStore } from "@lcode/shared/node";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import type { Model, ModelRequest, ModelEvent } from "@lcode/contracts";
import { createSqliteSessionStore } from "../storage/session-store.js";
import { createModel } from "./model.js";
import { ModelPrivacyOwner } from "./privacy-owner.js";
import { withModelPrivacy } from "./privacy-model.js";

const secret = "sk-fixture-0123456789abcdefghijklmnop";
const token = /\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/u;
const scope = { sessionId: "privacy-fixture", workspaceIdentity: "fixture:workspace" };
const request: ModelRequest = {
  messages: [{ role: "user", content: `api_key=${secret}` }],
  options: { maxOutputTokens: 1024, reasoningLevel: "low" },
};
function model(
  execute: (
    r: ModelRequest,
  ) => Promise<{ text: string; toolCalls?: { id: string; name: string; input: unknown }[] }>,
  stream?: (r: ModelRequest) => AsyncIterable<ModelEvent>,
  providerId = "fixture",
): Model {
  return createModel({
    providerId: providerId as never,
    modelId: "fixture-model" as never,
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: 200000,
      inputFormat: {
        supportsText: true,
        supportsImage: false,
        supportsAudio: false,
        supportsVideo: false,
        supportsPdf: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: true,
    },
    optionSpecs: {
      maxOutputTokens: { max: 1024, map: "{}" },
      reasoningLevel: { values: ["low"], map: "{}" },
    },
    executor: {
      generateText: async (r) => ({
        ...(await execute(r)),
        finishReason: "stop",
        usage: { inputTokens: 30, outputTokens: 5 },
      }),
      streamText: stream ?? async function* () {},
    },
  });
}
async function fixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lcode-privacy-test-"));
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  await store.createSession({
    id: scope.sessionId as never,
    projectID: "fixture" as never,
    directory: "fixture",
    title: "fixture",
    slug: "fixture",
    version: "1",
  });
  const cipher = await prepareLCodeCredentialStore(join(dir, "credentials.json"), { env: {} });
  t.after(async () => {
    store.close();
    const target = resolve(dir);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("lcode-privacy-test-"));
    await rm(target, { recursive: true, force: true });
  });
  return { store, cipher, owner: new ModelPrivacyOwner(store, async () => cipher) };
}
test("outbound projection is isolated, encrypted before inference, restored after cold recovery", async (t) => {
  const f = await fixture(t);
  let outgoing = "";
  const inner = model(async (r) => {
    outgoing = String(r.messages[0]!.content);
    assert.ok(!outgoing.includes(secret));
    const rows = await f.store.sessionEntries!({
      sessionID: scope.sessionId as never,
      type: `runtime/model_privacy/${wrapped.privacyScope}`,
      limit: 1,
    });
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(secret));
    return {
      text: outgoing,
      toolCalls: [{ id: "call", name: "Bash", input: { command: outgoing } }],
    };
  });
  const options = {
    owner: f.owner,
    scope: () => scope,
    policy: () => resolveProviderExecutionPolicy(),
  };
  const wrapped = withModelPrivacy(inner, options);
  const result = await wrapped.generateText(request);
  assert.equal(request.messages[0]!.content, `api_key=${secret}`);
  assert.equal(result.text, `api_key=${secret}`);
  assert.deepEqual(result.toolCalls?.[0]?.input, { command: `api_key=${secret}` });
  assert.ok(!JSON.stringify(result.providerMetadata).includes(secret));
  const previous = outgoing;
  const recovered = withModelPrivacy(
    model(async () => ({ text: previous })),
    { ...options, owner: new ModelPrivacyOwner(f.store, async () => f.cipher) },
  );
  assert.equal(
    (
      await recovered.generateText({
        ...request,
        messages: [{ role: "user", content: "Continue" }],
      })
    ).text,
    `api_key=${secret}`,
  );
});
test("streaming restores cross-chunk text and escaped JSON, final tool inputs remain exact", async (t) => {
  const f = await fixture(t);
  const inner = model(
    async () => ({ text: "" }),
    async function* (r) {
      const placeholder = String(r.messages[0]!.content).match(token)![0];
      yield { type: "text_start", id: "text" };
      for (const text of placeholder) yield { type: "text_delta", id: "text", text };
      yield { type: "text_end", id: "text" };
      yield { type: "tool_input_start", id: "call", toolName: "Bash" };
      for (const delta of JSON.stringify({ command: placeholder }))
        yield { type: "tool_input_delta", id: "call", delta };
      yield { type: "tool_input_end", id: "call" };
      yield {
        type: "tool_call",
        toolCall: { id: "call", name: "Bash", input: { command: placeholder } },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: { inputTokens: 10 } };
    },
  );
  const wrapped = withModelPrivacy(inner, {
    owner: f.owner,
    scope: () => scope,
    policy: () => resolveProviderExecutionPolicy(),
  });
  // 修复：默认标准库未声明 Array.fromAsync，沿用现有流测试的逐项收集以保留事件类型。
  const events: ModelEvent[] = [];
  for await (const event of wrapped.streamText(request)) {
    events.push(event);
  }
  assert.equal(
    events
      .filter((e) => e.type === "text_delta")
      .map((e) => e.text)
      .join(""),
    secret,
  );
  assert.deepEqual(
    JSON.parse(
      events
        .filter((e) => e.type === "tool_input_delta")
        .map((e) => e.delta)
        .join(""),
    ),
    { command: secret },
  );
  assert.deepEqual(events.find((e) => e.type === "tool_call")?.toolCall.input, { command: secret });
});
test("persistence failure, blocked rule and unknown tool placeholders never dispatch or execute", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const inner = model(async () => {
    calls++;
    return {
      text: "",
      toolCalls: [
        { id: "bad", name: "Bash", input: { command: "{{LCODE_KEY_" + "a".repeat(32) + "}}" } },
      ],
    };
  });
  const broken = new ModelPrivacyOwner(
    {
      sessionEntries: f.store.sessionEntries.bind(f.store),
      saveSessionEntry: async () => {
        throw Error("fixture persistence failure");
      },
    },
    async () => f.cipher,
  );
  const options = { scope: () => scope, policy: () => resolveProviderExecutionPolicy() };
  await assert.rejects(
    withModelPrivacy(inner, { ...options, owner: broken }).generateText(request),
  );
  assert.equal(calls, 0);
  await assert.rejects(
    withModelPrivacy(inner, {
      ...options,
      owner: f.owner,
      policy: () =>
        resolveProviderExecutionPolicy({
          privacy: { rules: [{ id: "block", pattern: "fixture", action: "block" }] },
        }),
    }).generateText(request),
  );
  assert.equal(calls, 0);
  const result = await withModelPrivacy(inner, { ...options, owner: f.owner }).generateText(
    request,
  );
  assert.deepEqual(result.toolCalls, [
    { id: "bad", name: "Bash", input: {}, inputError: { code: "unknown_privacy_placeholder" } },
  ]);
  assert.equal(calls, 1);
});
test("scope and native windows bind to privacy revision without modifying ciphertext", async (t) => {
  const f = await fixture(t);
  let text = "";
  const inner = model(async (r) => {
    text = String(r.messages[0]!.content);
    return { text };
  });
  inner.compact = async () => ({
    status: "compacted",
    window: {
      version: 1,
      protocol: "openai-responses",
      scopeKey: "a".repeat(64),
      modelId: "fixture-model",
      payload: '["opaque-signed-fixture"]',
      requestShapeHash: "b".repeat(64),
    },
    usage: { inputTokens: 10 },
  });
  const options = {
    owner: f.owner,
    scope: () => scope,
    policy: () => resolveProviderExecutionPolicy(),
  };
  const wrapped = withModelPrivacy(inner, options);
  const compact = await wrapped.compact!(request);
  assert.equal(compact.status, "compacted");
  if (compact.status !== "compacted") throw Error("missing window");
  assert.equal(compact.window.payload, '["opaque-signed-fixture"]');
  assert.equal(compact.window.privacyScope, wrapped.privacyScope);
  const changed = withModelPrivacy(inner, {
    ...options,
    policy: () => resolveProviderExecutionPolicy({ privacy: { emails: true } }),
  });
  await assert.rejects(
    changed.generateText({
      ...request,
      nativeContext: { window: compact.window, marker: "fixture" },
    }),
    /scope changed/u,
  );
  assert.notEqual(changed.privacyScope, wrapped.privacyScope);
});

test("one global switch covers OAuth, API keys and compatible models without per-provider setup", async (t) => {
  const f = await fixture(t);
  let enabled = false;
  let calls = 0;
  for (const providerId of ["oauth:fixture", "api-key-fixture", "compatible-fixture"]) {
    const inner = model(
      async (r) => {
        calls++;
        const outgoing = String(r.messages[0]!.content);
        assert.equal(outgoing.includes(secret), !enabled);
        return { text: outgoing };
      },
      undefined,
      providerId,
    );
    const wrapped = withModelPrivacy(inner, {
      owner: f.owner,
      scope: () => scope,
      policy: () => resolveProviderExecutionPolicy(),
      enabled: () => enabled,
    });
    const before = (await f.store.sessionEntries!({ sessionID: scope.sessionId as never })).length;
    enabled = false;
    assert.equal((await wrapped.generateText(request)).text, `api_key=${secret}`);
    assert.equal(wrapped.privacyScope, undefined);
    assert.equal(
      (await f.store.sessionEntries!({ sessionID: scope.sessionId as never })).length,
      before,
      "disabled switch does not create recovery state",
    );
    enabled = true;
    assert.equal((await wrapped.generateText(request)).text, `api_key=${secret}`);
    assert.ok(wrapped.privacyScope);
  }
  assert.equal(calls, 6);
});

test("interleaved text blocks keep independent streaming restoration buffers", async (t) => {
  const f = await fixture(t);
  const inner = model(
    async () => ({ text: "" }),
    async function* (r) {
      const p = String(r.messages[0]!.content).match(token)![0];
      yield { type: "text_delta", id: "one", text: p.slice(0, 16) };
      yield { type: "text_delta", id: "two", text: "safe" };
      yield { type: "text_end", id: "two" };
      yield { type: "text_delta", id: "one", text: p.slice(16) };
      yield { type: "text_end", id: "one" };
      yield { type: "finish", finishReason: "stop", usage: {} };
    },
  );
  const wrapped = withModelPrivacy(inner, {
    owner: f.owner,
    scope: () => scope,
    policy: () => resolveProviderExecutionPolicy(),
  });
  // 修复：默认标准库未声明 Array.fromAsync，沿用现有流测试的逐项收集以保留事件类型。
  const events: ModelEvent[] = [];
  for await (const event of wrapped.streamText(request)) {
    events.push(event);
  }
  assert.equal(
    events.flatMap((e) => (e.type === "text_delta" && e.id === "one" ? [e.text] : [])).join(""),
    secret,
  );
  assert.equal(
    events.flatMap((e) => (e.type === "text_delta" && e.id === "two" ? [e.text] : [])).join(""),
    "safe",
  );
});

test("explicit request privacy restores auxiliary results without a session row or native replay window", async () => {
  let body = "";
  const inner = model(async (r) => {
    body = String(r.messages[0]!.content);
    return { text: body };
  });
  inner.compact = async () => {
    throw Error("native call must not run");
  };
  const owner = new ModelPrivacyOwner({}, async () => {
    throw Error("stateless calls must not need a credential file");
  });
  const wrapped = withModelPrivacy(inner, {
    owner,
    scope: () => ({ ...scope, lifetime: "request", requestId: "fixture-request" }),
    policy: () => resolveProviderExecutionPolicy(),
  });
  const result = await wrapped.generateText(request);
  assert.ok(!body.includes(secret));
  assert.equal(result.text, `api_key=${secret}`);
  assert.equal(wrapped.nativeCompactionCapability?.status, "unsupported");
  await assert.rejects(wrapped.compact!(request), /cannot produce a reusable native window/u);
});
