import assert from "node:assert/strict";
import test from "node:test";
import { resolveLCodeBuiltinPromptCommand } from "../src/builtin-prompt-command.js";

test("a bare learn reviews actual configuration across the four settings surfaces", () => {
  const prompt = resolveLCodeBuiltinPromptCommand("/learn")!;
  for (const evidence of [
    /ManagePromptConfig/,
    /inspect/i,
    /prompt library/i,
    /model bindings/i,
    /project fallback/i,
    /auto.apply/i,
    /personal/i,
    /collaboration/i,
    /member directory/i,
    /numbered/i,
    /current value/i,
    /proposed change/i,
    /wait for the user to select/i,
  ])
    assert.match(prompt, evidence);
});

test("deferred tools require discovery before inspection and missing sources stay unknown", () => {
  const prompt = resolveLCodeBuiltinPromptCommand("/learn --review personal rules")!;
  assert.match(prompt, /ToolSearch/);
  assert.match(prompt, /next model request/i);
  assert.match(prompt, /unavailable/i);
  assert.match(prompt, /Review scope:\npersonal rules/);
  assert.match(prompt, /only the requested scope/i);
});

test("a named target and multiline request survive expansion with a scoped write and verification", () => {
  const request = "@two members/api\n新增发布验收规则";
  const prompt = resolveLCodeBuiltinPromptCommand(`/learn ${request}`)!;
  assert.ok(prompt.includes(`Requested rule or scope:\n${request}`));
  assert.match(prompt, /projectMemberId/);
  assert.match(prompt, /Read.*Edit.*Write/s);
  assert.match(prompt, /re-read/i);
  assert.match(prompt, /explicit.*target/i);
  assert.match(prompt, /equivalent/i);
  assert.match(prompt, /version conflict/i);
});

test("the independent memory command is not expanded as learn", () => {
  assert.equal(resolveLCodeBuiltinPromptCommand("/memory"), undefined);
});
