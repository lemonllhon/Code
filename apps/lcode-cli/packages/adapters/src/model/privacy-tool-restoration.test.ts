import assert from "node:assert/strict";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine } from "./privacy-engine.js";
import { collect, replayFixture, request, secret, unknownToken } from "./privacy-replay.fixture.js";

const policy = resolveProviderExecutionPolicy().privacy;
const publicCommand =
  "echo $LCODE_PROJECT_DIR ${LCODE_PLUGIN_ROOT} %LCODE_APP_VERSION% $env:LCODE_SESSION_ID";
const sourceSnippets = [
  "const { LCODE_PROJECT_DIR } = process.env",
  "const { LCODE_PROJECT_DIR, LCODE_PLUGIN_ROOT } = process.env",
  "const {\n  LCODE_PROJECT_DIR = '.'\n} = process.env",
  "env: {LCODE_PLUGIN_ROOT: dir}",
  "echo ${value:-${LCODE_PROJECT_DIR}}",
];
const publicInput = {
  command: publicCommand,
  nested: ["process.env.LCODE_APP_VERSION", "my_lcode_config", "LCODE_"],
  snippets: sourceSnippets,
};
const publicRequest = { ...request, messages: [{ role: "user" as const, content: "fixture" }] };

test("strict restoration distinguishes public identifiers from damaged or foreign tokens", () => {
  const engine = new PrivacyEngine(policy, "01".repeat(32));
  const token = engine.mask(secret);
  const body = token.slice(2, -2);
  const other = new PrivacyEngine(policy, "02".repeat(32));
  assert.equal(
    engine.restore(`${publicCommand} ${token} my_lcode_config`, true),
    `${publicCommand} ${secret} my_lcode_config`,
  );
  for (const invalid of [
    "{{LCODE_INCOMPLETE",
    "{{ LCODE_PROJECT_DIR }}",
    "{{ LCODE_PROJECT_DIR: dir }",
    "LCODE_PROJECT_DIR}}",
    "{ LCODE_PROJECT_DIR",
    "{ lcode_unknown_broken }",
    "LCODE_KEY_",
    "lcode_key_broken",
    "LCODE_OTHER_" + "a".repeat(31),
    "LCODE_OTHER_" + "z".repeat(32),
    "LCODE_CREDENTIAL_abcdef",
    "x" + body,
    body + "_tail",
    "${" + unknownToken.slice(2, -2) + "}",
    other.mask(secret),
    other.issueVisualToken(secret, "KEY"),
  ]) {
    assert.equal(engine.restore(invalid), invalid);
    for (const value of [`${invalid} ${token}`, `${token} ${invalid}`]) {
      assert.throws(() => engine.restore(value, true), /Unknown privacy placeholder/u);
    }
  }
});

test("code punctuation never exempts a whole argument or a reserved token shape", () => {
  const engine = new PrivacyEngine(policy);
  for (const code of sourceSnippets) {
    assert.equal(engine.restore(code, true), code);
    assert.throws(
      () => engine.restore(`${code} ${unknownToken}`, true),
      /Unknown privacy placeholder/u,
    );
    for (const marker of ["LCODE_KEY_broken", "LCODE_OTHER_" + "a".repeat(32), unknownToken]) {
      const malformed = code.replace(/LCODE_(?:PROJECT_DIR|PLUGIN_ROOT)/u, marker);
      assert.throws(() => engine.restore(malformed, true), /Unknown privacy placeholder/u);
    }
  }
});

test("stream and non-stream tools accept ordinary project identifiers with no issued tokens", async (t) => {
  const f = await replayFixture(t);
  const toolCall = { id: "fixture-call", name: "Bash", input: publicInput };
  f.reply.generate = async () => ({
    text: "",
    usage: {},
    finishReason: "tool-calls",
    toolCalls: [toolCall],
    toolResults: [{ ...toolCall, output: "ok" }],
  });
  f.reply.stream = async function* () {
    yield { type: "tool_input_start", id: toolCall.id, toolName: toolCall.name };
    const json = JSON.stringify(publicInput);
    for (const delta of json) yield { type: "tool_input_delta", id: toolCall.id, delta };
    yield { type: "tool_input_end", id: toolCall.id };
    yield { type: "tool_call", toolCall };
  };
  const model = f.wrap();
  const result = await model.generateText(publicRequest);
  assert.deepEqual(result.toolCalls?.[0]?.input, publicInput);
  assert.deepEqual(result.toolResults?.[0]?.input, publicInput);
  const events = await collect(model.streamText(publicRequest));
  const json = events.flatMap((e) => (e.type === "tool_input_delta" ? [e.delta] : [])).join("");
  assert.deepEqual(JSON.parse(json), publicInput);
  assert.deepEqual(events.find((e) => e.type === "tool_call")?.toolCall.input, publicInput);
});

test("unknown arguments isolate one local call without losing its sibling or leaking the input", async (t) => {
  const f = await replayFixture(t);
  const model = f.wrap();
  const sibling = { id: "good", name: "Read", input: { file_path: "fixture" } };
  const bad = { id: "bad", name: "Bash", input: { command: secret, nested: [unknownToken] } };
  const failure = {
    id: bad.id,
    name: bad.name,
    input: {},
    inputError: { code: "unknown_privacy_placeholder" },
  };
  f.reply.generate = async () => ({
    text: "",
    usage: {},
    finishReason: "tool-calls",
    toolCalls: [sibling, bad],
  });
  f.reply.stream = async function* () {
    yield { type: "tool_call", toolCall: sibling };
    yield { type: "tool_input_start", id: bad.id, toolName: bad.name };
    yield { type: "tool_input_delta", id: bad.id, delta: JSON.stringify(bad.input) };
    yield { type: "tool_input_end", id: bad.id };
    yield { type: "tool_call", toolCall: bad };
    yield { type: "finish", finishReason: "tool-calls", usage: {} };
  };
  const result = await model.generateText(request);
  assert.deepEqual(result.toolCalls, [sibling, failure]);
  const events = await collect(model.streamText(request));
  assert.deepEqual(
    events.flatMap((e) => (e.type === "tool_call" ? [e.toolCall] : [])),
    [sibling, failure],
  );
  assert.equal(events.at(-1)?.type, "finish");
  assert.equal(f.calls.length, 2);
  assert.equal(bad.input.nested[0], unknownToken);
});

test("provider execution or an existing result forbids suggesting that a call never ran", async (t) => {
  const f = await replayFixture(t);
  const model = f.wrap();
  const toolCall = {
    id: "fixture-call",
    name: "Bash",
    input: { command: `${secret} ${unknownToken}` },
  };
  const check = (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Unknown privacy placeholder.*original source/u);
    assert.deepEqual({ ...error }, { code: "unknown_privacy_placeholder", stage: "tool_input" });
    assert.ok(!error.message.includes(unknownToken));
    assert.ok(!error.message.includes(secret));
    return true;
  };
  for (const output of [
    { toolCalls: [{ ...toolCall, providerExecuted: true }] },
    { toolResults: [{ ...toolCall, output: "ok" }] },
    { toolCalls: [toolCall], toolResults: [{ ...toolCall, input: {}, output: "ok" }] },
  ]) {
    f.reply.generate = async () => ({ text: "", usage: {}, finishReason: "tool-calls", ...output });
    await assert.rejects(model.generateText(request), check);
  }
  f.reply.stream = async function* () {
    yield {
      type: "tool_input_start",
      id: toolCall.id,
      toolName: toolCall.name,
      providerExecuted: true,
    };
    yield { type: "tool_input_delta", id: toolCall.id, delta: JSON.stringify(toolCall.input) };
    yield { type: "tool_input_end", id: toolCall.id };
    yield { type: "tool_call", toolCall };
  };
  const delivered: string[] = [];
  await assert.rejects(async () => {
    for await (const event of model.streamText(request)) delivered.push(event.type);
  }, check);
  assert.ok(delivered.includes("tool_input_end"));
  assert.ok(!delivered.includes("tool_call"));
  f.reply.stream = async function* () {
    yield { type: "tool_call", toolCall: { ...toolCall, providerExecuted: true } };
  };
  await assert.rejects(collect(model.streamText(request)), check);
  assert.equal(f.calls.length, 5);
});

test("foreign tokens in a request stop dispatch and suggest removing copied placeholders", async (t) => {
  const f = await replayFixture(t);
  await assert.rejects(
    f.wrap().generateText({ ...request, messages: [{ role: "user", content: unknownToken }] }),
    {
      code: "unknown_privacy_placeholder",
      stage: "request_input",
      message: /Remove copied placeholders/u,
    },
  );
  assert.equal(f.calls.length, 0);
});
