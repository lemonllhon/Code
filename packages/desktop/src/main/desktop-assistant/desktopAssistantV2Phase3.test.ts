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

test("V2 Phase 3: running session steers via guide for auto/corrections while ask/look keep queue isolation", () => {
  assert.equal(
    resolveAssistantRequestedDelivery({
      text: "不对，改成搜索 Rust 所有权",
      mode: "act",
      sessionRunning: true,
    }),
    "guide",
  );
  assert.equal(
    resolveAssistantRequestedDelivery({
      text: "顺便打开记事本",
      mode: "auto",
      sessionRunning: true,
    }),
    "guide",
  );
  assert.equal(
    resolveAssistantRequestedDelivery({
      text: "不对，解释一下这里",
      mode: "ask",
      sessionRunning: true,
    }),
    "queue",
  );
  assert.equal(
    resolveAssistantRequestedDelivery({
      text: "打开计算器",
      mode: "auto",
      sessionRunning: false,
    }),
    "queue",
  );
});
