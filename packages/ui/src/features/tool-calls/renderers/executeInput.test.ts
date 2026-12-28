import assert from "node:assert/strict";
import test from "node:test";
import { getExecuteContentParts, getExecuteSecondaryText } from "./executeInput.js";

test("getExecuteSecondaryText and getExecuteContentParts format Bash and BashBatch inputs cleanly", () => {
  assert.equal(getExecuteSecondaryText({ command: "git status -sb" }), "git status -sb");
  assert.equal(
    getExecuteSecondaryText({
      command: 'cd /repo && export PATH="/node:/usr/bin" && pnpm typecheck 2>&1 | tail -12',
      description: "Run full typecheck with 8 GiB heap",
    }),
    "Run full typecheck with 8 GiB heap",
  );
  assert.equal(
    getExecuteSecondaryText({
      command: "pnpm typecheck",
      description: "   ",
    }),
    "pnpm typecheck",
  );
  assert.deepEqual(
    getExecuteContentParts({
      command: "cd /repo && pnpm typecheck",
      description: "Run full typecheck",
    }),
    {
      executionCommand: "cd /repo && pnpm typecheck",
    },
  );
  assert.deepEqual(getExecuteContentParts({ command: "git status -sb" }), {
    executionCommand: "git status -sb",
  });

  assert.equal(
    getExecuteSecondaryText({
      cmds: ["git status --short", "git log -n 5 --oneline"],
      description: "Check repo status and recent commits",
    }),
    "Check repo status and recent commits",
  );
  assert.equal(
    getExecuteSecondaryText({
      cmds: ["git status --short", "git log -n 5 --oneline"],
    }),
    "2 commands: git status --short",
  );
  assert.deepEqual(
    getExecuteContentParts({
      cmds: ["git status --short", "git log -n 5 --oneline"],
    }),
    {
      executionCommand: "git status --short\ngit log -n 5 --oneline",
    },
  );

  const dagInput = {
    jobs: [
      { id: "head", cmd: "git rev-parse --short HEAD" },
      { id: "show", cmd: "git show $OUT_head --stat", after: ["head"] },
    ],
  };
  assert.equal(getExecuteSecondaryText(dagInput), "2 jobs: git rev-parse --short HEAD");
  assert.deepEqual(getExecuteContentParts(dagInput), {
    executionCommand:
      "# [head]\ngit rev-parse --short HEAD\n\n# [show] (after: head)\ngit show $OUT_head --stat",
  });
});
