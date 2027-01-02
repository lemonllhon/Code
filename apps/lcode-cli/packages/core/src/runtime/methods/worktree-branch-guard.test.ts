import assert from "node:assert/strict";
import test from "node:test";
import { createMockRuntime } from "./lint-runtime-fixture.js";

for (const kind of ["single", "set", "project"] as const) {
  test(`Bash derives branch protection from trusted ${kind} workspace binding`, async (t) => {
    const workspacePath = process.cwd();
    const workspaceBinding = {
      workspacePath,
      workspaceKey: workspacePath,
      ...(kind === "single" ? { executionBindingId: "fixture-binding" } : {}),
      ...(kind === "project" ? { projectCombinationId: "project" } : {}),
      ...(kind === "set"
        ? {
            executionSetRef: {
              executionSetId: "a".repeat(32),
              projectId: "project",
              origin: { workspacePath: "/source" },
              bindings: [
                { repositoryId: "b".repeat(32), bindingId: "c".repeat(32), workspacePath },
              ],
            },
          }
        : {}),
    };
    let calls = 0;
    const { runtime } = createMockRuntime(
      {
        mode: "yolo",
        toolAllowlist: ["Bash"],
        workingDirectory: workspacePath,
        workspacePath,
        workspaceBinding,
      },
      undefined,
      undefined,
      {
        executionPort: {
          run: async () => {
            calls++;
            throw new Error("fixture received command");
          },
        },
      },
    );
    t.after(() => runtime.beginShutdown());
    const result = await runtime.executor.execute({
      id: "switch",
      name: "Bash",
      input: { command: "git switch -c new HEAD" },
    });
    assert.equal(result.success, false);
    assert.match(
      result.error?.message ?? "",
      kind === "project" ? /fixture received command/ : /managed worktree.*git branch <name> HEAD/i,
    );
    assert.equal(calls, kind === "project" ? 1 : 0);
  });
}
