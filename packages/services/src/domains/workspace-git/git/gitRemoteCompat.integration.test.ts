import assert from "node:assert/strict";
import test from "node:test";
import type {
  GitCommandExecutionOptions,
  GitCommandExecutionResult,
} from "./providers/gitCommandProvider.js";
import { publishFixture } from "#src/domains/workspace-git/testing/gitPublishTestHelpers.js";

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

test("switchBranch and createBranchAndSwitch fall back to git checkout when remote Git lacks git switch", async (t) => {
  let switchRejections = 0;
  const f = await publishFixture(t, (command) => ({
    ...command,
    async run(params) {
      if (params.args[0] === "switch") {
        switchRejections++;
        return syntheticErrorResult(
          params,
          1,
          "git: 'switch' is not a git command. See 'git --help'.\n",
        );
      }
      return command.run(params);
    },
  }));

  const created = await f.service.createBranchAndSwitch({
    ...f.request,
    branchName: "legacy-created",
  });
  assert.equal(created.ok, true, JSON.stringify(created.issues));
  assert.equal(created.summary.branchName, "legacy-created");

  const fromMain = await f.service.createBranchAndSwitch({
    ...f.request,
    branchName: "legacy-from-main",
    startPoint: "main",
  });
  assert.equal(fromMain.ok, true, JSON.stringify(fromMain.issues));
  assert.equal(fromMain.summary.branchName, "legacy-from-main");

  const optionInjected = await f.service.createBranchAndSwitch({
    ...f.request,
    branchName: "legacy-invalid-start",
    startPoint: "--orphan",
  });
  assert.equal(optionInjected.ok, false);
  assert.equal(optionInjected.issues[0]?.code, "target-branch-not-found");

  const switchedBack = await f.service.switchBranch({
    ...f.request,
    targetBranchName: "main",
  });
  assert.equal(switchedBack.ok, true, JSON.stringify(switchedBack.issues));
  assert.equal(switchedBack.summary.branchName, "main");

  const missingBranch = await f.service.switchBranch({
    ...f.request,
    targetBranchName: "does-not-exist",
  });
  assert.equal(missingBranch.ok, false);
  assert.equal(missingBranch.issues[0]?.code, "target-branch-not-found");
  assert.ok(switchRejections >= 5);
});
