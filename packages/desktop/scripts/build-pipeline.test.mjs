import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { prepareDesktopBundleInputs } from "./bundle.mjs";
import {
  createDesktopProductionBuildPlan,
  runDesktopProductionBuildStep,
} from "./run-production-build.mjs";

for (const skipPrepare of [false, true]) {
  for (const skipBuild of [false, true]) {
    test(`bundle prepares at most once (skipPrepare=${skipPrepare}, skipBuild=${skipBuild})`, async () => {
      const calls = [];
      const buildEnv = { LCODE_TARGET_OS: "win", LCODE_TARGET_ARCH: "x64" };
      const miseTarget = { os: "windows", arch: "x64" };
      await prepareDesktopBundleInputs({
        skipPrepare,
        skipBuild,
        buildEnv,
        miseTarget,
        runBuildCommand: async (command, args, env) => {
          assert.equal(command, "pnpm");
          assert.equal(env, buildEnv);
          calls.push(args);
        },
        validateMise: async ({ target }) => {
          assert.equal(target, miseTarget);
          calls.push(["validate"]);
        },
      });
      assert.deepEqual(calls, [
        skipPrepare ? ["validate"] : ["prepare:runtime-assets"],
        ...(!skipBuild ? [["run", "build:no-runtime-assets"]] : []),
      ]);
      const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
      assert.match(pkg.scripts.build, /prepare:runtime-assets/);
      assert.doesNotMatch(pkg.scripts["build:no-runtime-assets"], /prepare:runtime-assets/);
    });
  }
}

for (const skipPrepare of [false, true]) {
  test(`failed ${skipPrepare ? "validation" : "preparation"} blocks compilation`, async () => {
    const calls = [];
    await assert.rejects(
      prepareDesktopBundleInputs({
        skipPrepare,
        skipBuild: false,
        buildEnv: {},
        miseTarget: {},
        runBuildCommand: async (_command, args) => {
          calls.push(args);
          throw new Error("fixture preparation failed");
        },
        validateMise: async () => {
          throw new Error("fixture validation failed");
        },
      }),
      /fixture/,
    );
    assert.deepEqual(calls, skipPrepare ? [] : [["prepare:runtime-assets"]]);
  });
}

for (const batch of [false, ...(process.platform === "win32" ? [true] : [])]) {
  test(`production command preserves ${batch ? "batch" : "native"} argv and exit failures`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-build argv 中文-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const reporter = join(directory, "argv reporter.mjs");
    await writeFile(
      reporter,
      `import {writeFile} from 'node:fs/promises';
await writeFile('received.json',JSON.stringify(process.argv.slice(2)));
process.exitCode=Number(process.env.FIXTURE_EXIT_CODE||0);`,
    );
    const shim = join(directory, "report.cmd");
    if (batch) await writeFile(shim, `@"${process.execPath}" "${reporter}" %*\r\n`);
    const values = [
      "",
      "中文参数 two words",
      "safe&echo injected>unexpected.txt",
      "literal|<>^()%NAME%!NAME!",
      'quote"value',
      "backslash\\",
    ];
    const step = {
      command: batch ? shim : process.execPath,
      args: [...(batch ? [] : [reporter]), ...values],
      cwd: directory,
      env: { ...process.env, FIXTURE_EXIT_CODE: "0" },
    };
    const warnings = [];
    const onWarning = (warning) => warnings.push(warning.code);
    process.on("warning", onWarning);
    t.after(() => process.off("warning", onWarning));
    await runDesktopProductionBuildStep(step);
    assert.deepEqual(JSON.parse(await readFile(join(directory, "received.json"), "utf8")), values);
    assert.deepEqual(
      (await readdir(directory)).sort(),
      ["argv reporter.mjs", "received.json", ...(batch ? ["report.cmd"] : [])].sort(),
    );
    assert.ok(!warnings.includes("DEP0190"));
    await assert.rejects(
      runDesktopProductionBuildStep({ ...step, env: { ...step.env, FIXTURE_EXIT_CODE: "7" } }),
      /code 7/,
    );
    await assert.rejects(
      runDesktopProductionBuildStep({ ...step, command: join(directory, "missing-command") }),
      { code: "ENOENT" },
    );
  });
}

test("desktop build and packaging do not bypass the shared argv encoder", async () => {
  for (const file of ["bundle.mjs", "run-production-build.mjs"]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /resolveSpawnRuntimeOptions|import\s*\{[^}]*\bspawn\b[^}]*\}\s*from\s*["']node:child_process/,
    );
    assert.match(source, /\bspawnCommand\(|\bspawn\s*=\s*spawnCommand\b/);
  }
});

test("production plan runs installed CLI entrypoints with the launcher Node", async () => {
  const { fileURLToPath } = await import("node:url");
  const plan = await createDesktopProductionBuildPlan({
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    baseEnv: { LCODE_TARGET_OS: "win" },
  });
  const steps = plan[0].parallel;
  assert.equal(steps.length, 2);
  for (const step of steps) {
    assert.equal(step.command, process.execPath);
    assert.equal(step.env.NODE_ENV, "production");
    assert.equal(step.env.LCODE_TARGET_OS, "win");
    assert.match(step.args[0], /(?:cli-default|vite)\.js$/);
    assert.doesNotMatch(step.args[0], /pnpm/);
  }
  assert.deepEqual(steps[1].args.slice(1), ["build"]);
});

test("phase heartbeat reports liveness and stops when the actual child exits", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const child = Object.assign(new EventEmitter(), { pid: 123 });
  const logs = [];
  const completed = runDesktopProductionBuildStep(
    { command: "fixture", args: [], cwd: "fixture", env: {}, label: "tsup" },
    { spawn: () => child, log: (message) => logs.push(message) },
  );
  t.mock.timers.tick(30_000);
  assert.ok(logs.some((message) => message.includes("[heartbeat] tsup pid=123")));
  child.emit("exit", 0, null);
  await completed;
  const count = logs.length;
  t.mock.timers.tick(60_000);
  assert.equal(logs.length, count);
  assert.match(logs.at(-1), /exited code=0/);
});

test("phase heartbeat stops on a failed child spawn", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const child = new EventEmitter();
  const logs = [];
  const completed = runDesktopProductionBuildStep(
    { command: "missing", args: [], cwd: "fixture", env: {}, label: "vite" },
    { spawn: () => child, log: (message) => logs.push(message) },
  );
  const rejected = assert.rejects(completed, /fixture spawn error/);
  child.emit("error", new Error("fixture spawn error"));
  await rejected;
  const count = logs.length;
  t.mock.timers.tick(60_000);
  assert.equal(logs.length, count);
  assert.match(logs.at(-1), /failed to start/);
});
