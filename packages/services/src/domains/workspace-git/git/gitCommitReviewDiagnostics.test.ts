import assert from "node:assert/strict";
import test from "node:test";
import { GitCommitMessageGenerator } from "./gitCommitMessageGenerator.js";

test("invalid Git review logs bounded schema coordinates without model content or unknown keys", async () => {
  const logs: unknown[] = [];
  let calls = 0;
  const secret = "synthetic-private-unknown-key";
  const generator = new GitCommitMessageGenerator({
    currentModelProvider: {
      readCurrentModel: async () => ({ providerId: "fixture", modelId: "model" }),
    },
    textGenerator: {
      generateText: async () => {
        calls++;
        return {
          text: JSON.stringify({
            decision: "keep",
            warnings: [],
            messages: Array.from({ length: 30 }, () => ({
              id: "one",
              message: 17,
              [secret]: "fixture private text",
            })),
            mergedMessage: "fix: fixture",
          }),
          selection: { providerId: "fixture", modelId: "model" },
        };
      },
    },
    logger: { warn: (...args: unknown[]) => logs.push(args) } as never,
  });
  await assert.rejects(generator.review({ workspacePath: "/fixture", groups: [], warnings: [] }));
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes("fixture private text"), false);
  assert.match(serialized, /invalid_type/);
  assert.match(serialized, /messages/);
  assert.ok(serialized.length < 2000);
});
