import assert from "node:assert/strict";
import test from "node:test";
import childProcess from "node:child_process";
import { once } from "node:events";
import { runAgyStartup, readAgyStartupDiagnostic } from "./agy-cli-startup.mjs";

function fixture(t) {
  const child = childProcess.spawn(process.execPath, ["-e", "process.stdin.resume()"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const proc = {
    child,
    stderrTail: "fixture-secret https://user:password@proxy.invalid private-account@example.test",
    dead: false,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "close");
        child.kill();
        await closed;
      }
    },
  };
  t.after(() => proc.stop());
  return proc;
}
const waiting = () => new Promise(() => {});

for (const stage of ["initialize", "session_new", "model_select", "mcp_tools"])
  test(`ACP startup reports ${stage} without leaking stderr`, async (t) => {
    const proc = fixture(t);
    await assert.rejects(
      runAgyStartup(
        proc,
        () => {
          proc.startup.enter(stage);
          return waiting();
        },
        { budgetMs: 30 },
      ),
      (error) => {
        assert.equal(error.code, "OAUTH_AGY_ACP_START_TIMEOUT");
        assert.equal(error.statusCode, 504);
        assert.equal(error.diagnostic.stage, stage);
        assert.equal(error.diagnostic.process, "started");
        assert.equal(error.diagnostic.stderr, "present");
        assert.equal(error.diagnostic.budgetMs, 30);
        assert.deepEqual(readAgyStartupDiagnostic(error), error.diagnostic);
        assert.ok(error.diagnostic.elapsedMs >= 25);
        assert.match(error.message, new RegExp(`stage=${stage}`));
        assert.doesNotMatch(
          JSON.stringify(error),
          /fixture-secret|password|proxy.invalid|example.test/,
        );
        assert.doesNotMatch(error.message, /fixture-secret|password|proxy.invalid|example.test/);
        return true;
      },
    );
  });

test("ACP public projection accepts only diagnostics owned by this adapter", () => {
  const forged = Object.assign(new Error("fixture"), {
    code: "OAUTH_AGY_ACP_START_TIMEOUT",
    diagnostic: { secret: "fixture-private-token" },
  });
  assert.equal(readAgyStartupDiagnostic(forged), undefined);
});

test("ACP keeps one budget across phases and blocks late startup", async () => {
  let spawned = false,
    cleaned = false;
  const proc = {
    child: null,
    stderrTail: "",
    stop: async () => {
      cleaned = true;
    },
  };
  const result = runAgyStartup(
    proc,
    async () => {
      proc.startup.enter("prepare");
      await new Promise((resolve) => setTimeout(resolve, 55));
      proc.startup.enter("spawn");
      spawned = true;
    },
    { budgetMs: 15 },
  );
  await assert.rejects(result, (error) => {
    assert.equal(error.diagnostic.stage, "prepare");
    assert.equal(error.diagnostic.process, "pending");
    assert.equal(error.diagnostic.stderr, "empty");
    return true;
  });
  await new Promise((resolve) => setTimeout(resolve, 65));
  assert.equal(spawned, false);
  assert.equal(cleaned, true);
});

test("ACP cancellation remains cancellation and prevents following phases", async (t) => {
  const proc = fixture(t),
    controller = new AbortController();
  const result = runAgyStartup(
    proc,
    () => {
      proc.startup.enter("initialize");
      return waiting();
    },
    { budgetMs: 500, signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.throws(() => proc.startup.enter("session_new"), { name: "AbortError" });
});

test("completed startup does not bind later model selection to an old request signal", async () => {
  const controller = new AbortController();
  const proc = { child: null, stderrTail: "", stop: async () => {} };
  await runAgyStartup(proc, async () => {}, { signal: controller.signal });
  controller.abort();
  assert.doesNotThrow(() => proc.startup.check());
  assert.doesNotThrow(() => proc.startup.enter("model_select"));
  assert.doesNotThrow(() => proc.startup.check({ acpRequestTimedOut: true }));
});

test("confirmed ACP RPC deadline is not reclassified as a model refusal", async () => {
  const proc = { child: null, stderrTail: "", stop: async () => {} };
  await assert.rejects(
    runAgyStartup(proc, async () => {
      proc.startup.enter("model_select");
      proc.startup.check(Object.assign(new Error("private-token"), { acpRequestTimedOut: true }));
    }),
    (error) => {
      assert.equal(error.code, "OAUTH_AGY_ACP_START_TIMEOUT");
      assert.equal(error.diagnostic.stage, "model_select");
      assert.doesNotMatch(error.message, /private-token/);
      return true;
    },
  );
});

test("phase transitions keep the original startup deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const proc = { child: null, stderrTail: "", stop: async () => {} };
  const result = runAgyStartup(
    proc,
    async () => {
      proc.startup.enter("initialize");
      await new Promise((resolve) => setTimeout(resolve, 45));
      proc.startup.enter("session_new");
      return waiting();
    },
    { budgetMs: 70 },
  );
  await Promise.resolve();
  t.mock.timers.tick(45);
  await Promise.resolve();
  t.mock.timers.tick(25);
  await assert.rejects(result, (error) => {
    assert.equal(error.diagnostic.stage, "session_new");
    assert.equal(error.diagnostic.budgetMs, 70);
    return true;
  });
});

test("production startup budget remains sixty seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const proc = { child: null, stderrTail: "", stop: async () => {} };
  let settled = false;
  const result = runAgyStartup(proc, waiting);
  result.catch(() => {
    settled = true;
  });
  await Promise.resolve();
  t.mock.timers.tick(59_999);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await assert.rejects(result, (error) => error.diagnostic.budgetMs === 60_000);
});

test("ACP process exit is distinct from timeout and strips child error details", async (t) => {
  const proc = fixture(t);
  const result = runAgyStartup(
    proc,
    async () => {
      proc.startup.enter("initialize");
      proc.child.kill();
      await once(proc.child, "close");
      proc.dead = true;
      throw new Error("fixture-secret private-account@example.test");
    },
    { budgetMs: 1000 },
  );
  await assert.rejects(result, (error) => {
    assert.equal(error.code, "OAUTH_AGY_ACP_PROCESS_EXITED");
    assert.equal(error.statusCode, 502);
    assert.equal(error.diagnostic.process, "exited");
    assert.doesNotMatch(error.message, /fixture-secret|example.test/);
    return true;
  });
});
