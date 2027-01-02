import assert from "node:assert/strict";
import test from "node:test";
import { requestProjectContextForWorkspace } from "./admission-project-context.js";
import { ProtocolRequestError } from "./server-types.js";

const workspace = { workspaceKey: "/task", workspacePath: "/task" };
const task = { ...workspace, executionBindingId: "binding", originWorkspacePath: "/repo" };
const data = {
  reasonCode: "guard.worktreeBinding.branch-changed",
  message: "Restore the task branch",
};
const failing = (error: Error) => ({
  requestClient: async (): Promise<never> => {
    throw error;
  },
});

test("worktree project admission exposes a validated host reason to the command ACK", async () => {
  const cause = new ProtocolRequestError(-32603, "Request failed", data);
  await assert.rejects(requestProjectContextForWorkspace(failing(cause), task, "chat"), {
    ...data,
    cause,
  });
});

test("ordinary scopes, malformed faults and unrelated request errors keep their identity", async () => {
  for (const [scope, error] of [
    [workspace, new ProtocolRequestError(-32603, "Not a worktree", data)],
    [task, new ProtocolRequestError(-32603, "Malformed", { ...data, extra: true })],
    [
      task,
      new ProtocolRequestError(-32603, "Set error", {
        ...data,
        reasonCode: "guard.worktreeRecoveryRequired",
      }),
    ],
    [task, Object.assign(new Error("Other"), { data })],
  ] as const) {
    await assert.rejects(
      requestProjectContextForWorkspace(failing(error), scope, "chat"),
      (actual: unknown) => actual === error,
    );
  }
});
