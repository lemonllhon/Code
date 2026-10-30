import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";

test("setup propagates native stderr and exit code and retains the diagnostic after restart", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.repo, "setup.cjs"),
    "process.stderr.write('npm error code EUSAGE\\nnpm error fixture lockfile mismatch\\n'); process.exitCode = 2;",
  );
  await f.command(f.repo, "add", "setup.cjs");
  await f.command(f.repo, "commit", "-m", "setup failure fixture");
  const command = `"${process.execPath}" setup.cjs`;
  const request = {
    workspacePath: f.repo,
    taskId: "diagnostic",
    requestId: "diagnostic",
    setupCommands: [command],
  };
  let failure = "";
  await assert.rejects(f.service.prepare(request), (error: Error) => {
    failure = error.message;
    assert.ok(failure.includes(command));
    assert.match(failure, /exit code 2/);
    assert.match(failure, /npm error code EUSAGE/);
    assert.match(failure, /fixture lockfile mismatch/);
    return true;
  });
  const binding = await createWorktreeService(f.options).getBinding({
    workspacePath: f.repo,
    taskId: request.taskId,
  });
  assert.equal(binding?.status, "failed");
  assert.equal(binding?.error, failure);
  assert.equal(binding?.setup?.nextCommand, 0);
  assert.equal(binding?.setup?.results[0]?.exitCode, 2);
  assert.match(binding?.preparation?.log ?? "", /npm error code EUSAGE/);
});

test("native long output retains the initial lockfile cause alongside the final diagnostic", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.repo, "failure.cjs"),
    "process.stdout.write('npm error Missing: fixture from lock file\\n' + 'x'.repeat(70000) + '\\nfinal diagnostic'); process.exitCode = 1;",
  );
  await f.command(f.repo, "add", ".");
  await f.command(f.repo, "commit", "-m", "long output fixture");
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "head-tail",
    requestId: "head-tail",
    recoveryVersion: 1,
    setupCommands: [`"${process.execPath}" failure.cjs`],
  });
  assert.equal(binding.recovery?.issue?.kind, "lockfile");
  assert.match(binding.error!, /Missing: fixture from lock file/);
  assert.match(binding.error!, /final diagnostic/);
  assert.ok(binding.error!.length < 4600);
});

test("long diagnostics are bounded and explicit retry resumes the failed step and clears the current error", async (t) => {
  const f = await fixture(t);
  const calls: string[] = [];
  let failing = true;
  const service = createWorktreeService({
    ...f.options,
    validate: async (_cwd, command) => {
      calls.push(command);
      return command === "npm ci" && failing
        ? { exitCode: 1, output: `${"progress\n".repeat(1500)}npm error fixture failure` }
        : { exitCode: 0, output: "done" };
    },
  });
  const request = {
    workspacePath: f.repo,
    taskId: "retry",
    requestId: "retry",
    setupCommands: ["first", "npm ci", "last"],
  };
  await assert.rejects(service.prepare(request), (error: Error) => {
    assert.match(error.message, /npm error fixture failure/);
    assert.match(error.message, /truncated/i);
    assert.ok(error.message.length < 4400);
    return true;
  });
  assert.deepEqual(calls, ["first", "npm ci"]);
  failing = false;
  const binding = await service.prepare({ ...request, retrySetup: true });
  assert.deepEqual(calls, ["first", "npm ci", "npm ci", "last"]);
  assert.equal(binding.status, "ready");
  assert.equal(binding.error, undefined);
  assert.equal(binding.setup?.results.filter((result) => result.exitCode !== 0).length, 1);
});

test("silent setup failure reports the exit code without inventing a cause", async (t) => {
  const f = await fixture(t);
  const service = createWorktreeService({
    ...f.options,
    validate: async () => ({ exitCode: 7, output: "  \n" }),
  });
  await assert.rejects(
    service.prepare({
      workspacePath: f.repo,
      taskId: "silent",
      requestId: "silent",
      setupCommands: ["prepare"],
    }),
    /exit code 7[\s\S]*No diagnostic output/,
  );
});

test("execution errors after streamed progress remain visible in both the failure and preparation log", async (t) => {
  const f = await fixture(t);
  const service = createWorktreeService({
    ...f.options,
    validate: async (_cwd, _command, onOutput) => {
      await onOutput?.("starting dependency preparation\n");
      throw new Error("fixture executable could not be started");
    },
  });
  await assert.rejects(
    service.prepare({
      workspacePath: f.repo,
      taskId: "spawn",
      requestId: "spawn",
      setupCommands: ["npm ci"],
    }),
    /fixture executable could not be started/,
  );
  const binding = await service.getBinding({ workspacePath: f.repo, taskId: "spawn" });
  assert.match(binding?.preparation?.log ?? "", /starting dependency preparation/);
  assert.match(binding?.preparation?.log ?? "", /fixture executable could not be started/);
  assert.match(binding?.error ?? "", /fixture executable could not be started/);
});
