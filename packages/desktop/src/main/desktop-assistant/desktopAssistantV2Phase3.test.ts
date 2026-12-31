import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyLocalDesktopReflex,
  resolveAssistantRequestedDelivery,
} from "./desktopAssistantLocalReflex.js";

test("V2 Phase 3: local reflex recognizes safe deterministic commands and refuses high-risk phrases", () => {
  assert.deepEqual(classifyLocalDesktopReflex("打开计算器"), {
    kind: "launchHint",
    canonicalId: "calculator",
    appDisplayName: "Calculator",
  });
  assert.deepEqual(classifyLocalDesktopReflex("往下翻"), {
    kind: "scroll",
    direction: "down",
    amount: 5,
  });
  assert.deepEqual(classifyLocalDesktopReflex("停止！"), { kind: "stop" });
  // High-risk verbs MUST NEVER trigger local reflex bypass.
  assert.equal(classifyLocalDesktopReflex("打开设置删除全部账号"), null);
  assert.equal(classifyLocalDesktopReflex("清空回收站"), null);
  assert.equal(classifyLocalDesktopReflex("发送邮件给老板"), null);
});

test("busy assistant submissions start a separate turn immediately", () => {
  assert.equal(resolveAssistantRequestedDelivery({ sessionRunning: true }), "startNow");
  assert.equal(resolveAssistantRequestedDelivery({ sessionRunning: false }), "queue");
});
