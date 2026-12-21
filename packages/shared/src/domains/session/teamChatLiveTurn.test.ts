import assert from "node:assert/strict";
import test from "node:test";
import { teamMemberLiveTurnSchema } from "./teamChatTypes.js";

const turn = { memberId: "member-1", phase: "thinking", toolCount: 26, updatedAt: 74_000 };
const tool = { tool: "Read", status: "completed", target: "index.ts" };

test("群聊进度快照兼容只带计数的旧版本，保留新版本最近的工具活动", () => {
  assert.equal(teamMemberLiveTurnSchema.parse(turn).recentTools, undefined);
  const recentTools = Array.from({ length: 12 }, () => tool);
  assert.deepEqual(
    teamMemberLiveTurnSchema.parse({ ...turn, recentTools }).recentTools,
    recentTools,
  );
});

test("群聊工具活动限制数量、长度和状态，不接收原始工具载荷", () => {
  const accepts = (recentTools: unknown[]) =>
    teamMemberLiveTurnSchema.safeParse({ ...turn, recentTools }).success;
  assert.equal(accepts(Array.from({ length: 13 }, () => tool)), false);
  for (const extra of [
    { tool: "a".repeat(121) },
    { target: "x".repeat(121) },
    { status: "unknown" },
    { input: {} },
    { output: "private" },
  ]) {
    assert.equal(accepts([{ ...tool, ...extra }]), false);
  }
});
