import assert from "node:assert/strict";
import { SessionEventType, type PermissionBrokerPort, type SessionEvent } from "@lcode/contracts";

const question = "Which checks should run?";
export const checkSelection = {
  questions: [
    {
      question,
      header: "Checks",
      multiSelect: false,
      options: [
        { label: "Quick", description: "Only changed files" },
        { label: "All", description: "Full suite" },
      ],
    },
  ],
};

// 由真实的交互端口释放等待。模型不能在答案到达前收到下一请求，也不能提前报告完成。
export function createChecklistQuestion() {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  let count = 0;
  const permissionBroker: PermissionBrokerPort = {
    async requestPermission(request) {
      assert.equal(request.toolName, "AskUserQuestion");
      count++;
      asked.resolve();
      await answer.promise;
      return {
        decision: "modify",
        modifiedInput: { ...checkSelection, answers: { [question]: "fixture-only" } },
      };
    },
  };
  return {
    permissionBroker,
    async waitForAnswer(turn: Promise<unknown>, requests: string[], events: SessionEvent[]) {
      try {
        await Promise.race([asked.promise, turn]);
        assert.equal(count, 1);
        assert.equal(requests.length, 8);
        assert.ok(!events.some((e) => e.type === SessionEventType.TurnComplete));
      } finally {
        answer.resolve();
      }
      await turn;
      assert.equal(count, 1);
      assert.ok(requests[8]?.includes("fixture-only"));
    },
  };
}
