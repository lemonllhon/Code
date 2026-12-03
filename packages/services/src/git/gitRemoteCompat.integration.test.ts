import assert from "node:assert/strict";
import test from "node:test";
import type {
  GitCommandExecutionOptions,
  GitCommandExecutionResult,
} from "./providers/gitCommandProvider.js";
import { publishFixture } from "./gitPublishTestHelpers.js";

function syntheticErrorResult(
  params: GitCommandExecutionOptions,
  exitCode: number,
  stderr: string,
): GitCommandExecutionResult {
  return {
    binaryPath: "git",
    cwd: params.cwd,
    args: params.args,
    stdout: "",
    stderr,
    exitCode,
    signal: null,
    durationMs: 0,
    timedOut: false,
    outputTruncated: false,
  };
}

test("listLocalBranches falls back cleanly when remote Git rejects %(worktreepath)", async (t) => {
  let sawLegacyFallback = false;
  const f = await publishFixture(t, (command) => ({
    ...command,
    async run(params) {
      if (
        params.args[0] === "for-each-ref" &&
        params.args.some((arg) => arg.includes("%(worktreepath)"))
      ) {
        sawLegacyFallback = true;
        return syntheticErrorResult(params, 128, "fatal: unknown field name: worktreepath\n");
      }
      return command.run(params);
    },
  }));
  await f.git("branch", "feature-alpha");
  const result = await f.service.getLocalBranches(f.request);
  assert.equal(sawLegacyFallback, true);
  assert.deepEqual(result.branches.map((branch) => branch.name).sort(), ["feature-alpha", "main"]);
  assert.equal(
    result.branches.every((branch) => branch.checkedOutPath === null),
    true,
  );
});

test("git publish safety and fast-forward preview work without --path-format=absolute", async (t) => {
  const f = await publishFixture(t, (command) => ({
    ...command,
    async run(params) {
      if (params.args.includes("--path-format=absolute")) {
        return syntheticErrorResult(
          params,
          129,
          "usage: git rev-parse --parseopt [<options>] -- [<args>...]\n",
        );
      }
      return command.run(params);
    },
  }));
  await f.remote("origin");
  await f.git("push", "-u", "origin", "main");
  const preview = await f.service.previewFastForward(f.request);
  assert.equal(preview.reason, "up-to-date");
  const integration = await f.service.getIntegrationSnapshot(f.request);
  assert.equal(integration.branch, "main");
  assert.equal(integration.nativeMode, null);
});
