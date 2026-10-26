import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSnapshot, SessionPhase } from "@lcode/shared/lcode-protocol-v4";
import { currentSessionPetActivity } from "./currentSessionPetActivity.js";

function snapshot(phase: SessionPhase, pending = false, sessionId = "current") {
  return {
    sessionId,
    control: { phase },
    pendingInteractions: pending ? [{ kind: "permission" }] : [],
  } as ConversationSnapshot;
}

test("宠物只读取当前会话的连续投影，不依赖近期任务列表", () => {
  for (const [phase, expected] of [
    ["prewarming", "running"],
    ["running", "running"],
    ["completedSuccess", "ready"],
    ["completedInterrupted", "idle"],
    ["error", "error"],
    ["draft", "idle"],
  ] as const) {
    assert.equal(
      currentSessionPetActivity("current", { status: "live", snapshot: snapshot(phase) }),
      expected,
    );
  }
  assert.equal(
    currentSessionPetActivity("current", { status: "live", snapshot: snapshot("running", true) }),
    "needsInput",
  );
});

test("切换会话、草稿及未加载时拒绝旧快照，断线不沿用旧的运行状态", () => {
  const running = snapshot("running");
  for (const sessionId of [null, "next"]) {
    assert.equal(
      currentSessionPetActivity(sessionId, { status: "live", snapshot: running }),
      "idle",
    );
  }
  assert.equal(currentSessionPetActivity("current", { status: "live", snapshot: null }), "idle");
  for (const status of ["connecting", "closed", "error"] as const) {
    assert.equal(currentSessionPetActivity("current", { status, snapshot: running }), "offline");
  }
});
