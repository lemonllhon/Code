import assert from "node:assert/strict";
import test from "node:test";
import { selectPrivacyHistory, type ModelInputMessage, type ModelRequest } from "@lcode/contracts";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine } from "./privacy-engine.js";
import { ModelPrivacyOwner } from "./privacy-owner.js";
import {
  collect,
  replayFixture,
  request,
  secret,
  tokenPattern,
  unknownToken,
} from "./privacy-replay.fixture.js";

const missing = "[LCODE_KNOWN_VALUE_UNAVAILABLE]";
const user: ModelInputMessage = { role: "user", content: "continue" };
const call = { id: "a", name: "Read", input: { value: unknownToken } };
const assistant: ModelInputMessage = { role: "assistant", content: "", toolCalls: [call] };
const tool: ModelInputMessage = { role: "tool", toolCallId: "a", toolName: "Read", content: "ok" };
const error = { code: "unknown_privacy_placeholder", stage: "request_input" };
function history(...messages: ModelInputMessage[]): ModelRequest {
  const all = [...messages, user];
  return { ...request, messages: all, privacyHistory: selectPrivacyHistory(all, messages.length) };
}

test("cold replay drops only unavailable historical atoms without changing stored messages", async (t) => {
  const f = await replayFixture(t);
  await f.wrap("previous").generateText(request);
  await f.wrap("current").generateText(request);
  const old = String(f.calls[0]!.messages[0]!.content).match(tokenPattern)![0];
  const known = String(f.calls[1]!.messages[0]!.content).match(tokenPattern)![0];
  const cold = f.wrap("current", new ModelPrivacyOwner(f.store, async () => f.cipher));
  const input = history(
    { role: "assistant", content: `a ${old} b ${known} c api_key=${secret}` },
    {
      role: "assistant",
      content: [{ type: "text", text: old }],
      toolCalls: [
        { ...call, input: { arg: [old, known] } },
        { ...call, id: "b", input: {} },
      ],
    },
    { ...tool, toolCallId: "b", content: [{ type: "text", text: "{{L_SEC_aaaaaaaa}}" }] },
    { ...tool, content: JSON.stringify({ value: old, api_key: secret }) },
  );
  const before = structuredClone(input);
  await cold.generateText(input);
  await collect(cold.streamText(input));
  assert.equal(f.calls.length, 4);
  assert.deepEqual(input, before);
  for (const sent of f.calls.slice(2)) {
    assert.ok(!("privacyHistory" in sent));
    assert.ok(!JSON.stringify(sent).includes(old));
    assert.ok(!JSON.stringify(sent).includes(secret));
    const [answer, batch, second, first] = sent.messages;
    assert.equal(answer?.content, `a ${missing} b ${known} c api_key=${known}`);
    assert.deepEqual(batch?.content, [{ type: "text", text: missing }]);
    assert.deepEqual(batch?.toolCalls?.[0]?.input, { arg: [missing, known] });
    assert.deepEqual(second?.content, [{ type: "text", text: missing }]);
    assert.deepEqual(JSON.parse(String(first?.content)), { value: missing, api_key: known });
  }
});

test("current, ambiguous or unfinished messages remain strict and never dispatch", async (t) => {
  const f = await replayFixture(t);
  const model = f.wrap();
  const previous: ModelInputMessage = { role: "assistant", content: unknownToken };
  const inputs: ModelRequest[] = [
    ...[undefined, -1, 0, 0.5, 2].map((end) => ({
      ...history(previous),
      privacyHistory: selectPrivacyHistory([previous, user], end),
    })),
    history({ role: "user", content: unknownToken }),
    history({ role: "system", content: unknownToken }),
    history({
      role: "assistant",
      content: [{ type: "file", mediaType: "text/plain", text: unknownToken }],
    }),
    history(assistant),
    history({ ...tool, content: unknownToken }),
    history(assistant, { ...tool, toolName: "Write" }),
    history(assistant, { ...tool, toolCallId: "b" }),
    history(assistant, tool, tool),
    history(assistant, tool, assistant, tool),
    history({ ...assistant, toolCalls: [call, { ...call, id: "b" }] }, tool),
    { ...history(assistant), messages: [assistant, user, tool] },
    { ...history(previous), messages: [{ ...previous }, user] },
    {
      ...history(previous),
      privacyHistory: selectPrivacyHistory([previous, { role: "system", content: "reminder" }], 1),
    },
    { ...history(previous), messages: [previous, user, assistant, tool, user] },
  ];
  for (const input of inputs) await assert.rejects(model.generateText(input), error);
  assert.equal(f.calls.length, 0);
});

test("history cannot bypass a block rule or turn missing keys into duplicate fields", async (t) => {
  const f = await replayFixture(t);
  const model = f.wrap("current", f.owner, () =>
    resolveProviderExecutionPolicy({
      privacy: { rules: [{ id: "block", pattern: "LCODE_KEY_", action: "block" }] },
    }),
  );
  await assert.rejects(
    model.generateText(history({ role: "assistant", content: unknownToken })),
    /Privacy rule blocked/u,
  );
  const input = { [unknownToken]: "one", [missing]: "two" };
  await assert.rejects(
    f.wrap().generateText(history({ ...assistant, toolCalls: [{ ...call, input }] }, tool)),
    error,
  );
  await assert.rejects(
    f.wrap().generateText(history(assistant, { ...tool, content: JSON.stringify(input) })),
    error,
  );
  assert.equal(f.calls.length, 0);
});

test("copied missing values and keys are never executable", async (t) => {
  const f = await replayFixture(t);
  f.reply.generate = async () => ({
    text: "",
    usage: {},
    finishReason: "tool_calls",
    toolCalls: [
      { ...call, input: { path: missing } },
      { ...call, id: "b", input: { [missing]: "value" } },
    ],
  });
  const result = await f.wrap().generateText(request);
  assert.equal(result.toolCalls?.length, 2);
  for (const tc of result.toolCalls!) {
    assert.deepEqual(tc.input, {});
    assert.equal(tc.inputError?.code, error.code);
  }
});

test("a missing value echoed in a sensitive field cannot acquire an executable mapping", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy);
  const omitted = engine.maskHistory(unknownToken, "api_key");
  const replayed = engine.mask(omitted, "api_key");
  assert.equal(replayed, missing);
  assert.equal(engine.distinct, 0);
  assert.throws(() => engine.restoreValue(replayed, true), {
    code: error.code,
    stage: "tool_input",
  });
});
