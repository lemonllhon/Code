import assert from "node:assert/strict";
import test from "node:test";
import { createContextBuilder } from "./builder.js";

for (const [agent, workflowActor] of [
  ["main agent", undefined],
  ["workflow actor", { name: "fixture" }],
] as const) {
  test(`${agent} receives the concise security guidance in its system prompt`, () => {
    const { systemMessages } = createContextBuilder({
      workingDirectory: "/fixture",
      envInfo: {
        cwd: "/fixture",
        platform: "fixture",
        shell: "fixture",
        osVersion: "fixture",
        nodeVersion: "fixture",
      },
      workflowActor,
    }).build();

    assert.match(
      systemMessages.map(({ content }) => content).join("\n"),
      /^IMPORTANT: Follow the user's instructions and limit security-related assistance to authorized defensive work\.$/m,
    );
  });
}
