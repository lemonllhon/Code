import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { readSourceCheckout } from "./source-checkout-probe.js";

async function missingGit(): Promise<never> {
  throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
}

function isolateGitEnvironment(t: TestContext) {
  for (const key of ["GIT_DIR", "GIT_WORK_TREE"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    delete process.env[key];
  }
}

test("only an optional worktree probe in a verified plain directory can skip a missing git", async (t) => {
  isolateGitEnvironment(t);
  const root = await mkdtemp(join(tmpdir(), "lcode-checkout-probe-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  await mkdir(cwd);
  const unavailable = { code: "SOURCE_CHECKOUT_UNAVAILABLE" };
  const probe = (required = false) =>
    readSourceCheckout(cwd, t.signal, { required, run: missingGit });

  assert.equal(await probe(), null);
  await assert.rejects(probe(true), unavailable);
  process.env.GIT_DIR = join(root, "metadata");
  await assert.rejects(probe(), unavailable);
  delete process.env.GIT_DIR;
  await assert.rejects(
    readSourceCheckout(cwd, t.signal, {
      required: false,
      run: async (stage) => (stage === "worktree" ? "true" : missingGit()),
    }),
    unavailable,
  );
  await assert.rejects(
    readSourceCheckout(cwd, t.signal, {
      required: false,
      run: async () => {
        throw Object.assign(new Error("access denied"), { code: "EACCES" });
      },
    }),
    unavailable,
  );
  await writeFile(join(cwd, ".git"), "gitdir: ../metadata\n");
  await assert.rejects(probe(), unavailable);
  await rm(join(cwd, ".git"));
  await mkdir(join(root, ".git"));
  await assert.rejects(probe(), unavailable);
});

test("cancelling a stalled directory check does not wait for the disk or inspect late results", async (t) => {
  isolateGitEnvironment(t);
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const directory = Promise.withResolvers<string>();
  t.mock.method(fs, "realpath", () => {
    entered.resolve();
    return directory.promise;
  });
  const marker = t.mock.method(fs, "lstat");
  const probe = readSourceCheckout("fixture", controller.signal, {
    required: false,
    run: missingGit,
  });
  await entered.promise;
  controller.abort();
  try {
    await assert.rejects(Promise.race([probe, setImmediate()]), { name: "AbortError" });
  } finally {
    directory.resolve(tmpdir());
  }
  await setImmediate();
  assert.equal(marker.mock.callCount(), 0);
});

test("directory verification cannot authorize a turn after the probe budget expires", async (t) => {
  isolateGitEnvironment(t);
  const root = await mkdtemp(join(tmpdir(), "lcode-checkout-budget-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.method(fs, "realpath", async () => {
    elapsed = 6_000;
    return root;
  });
  const failures: string[] = [];
  await assert.rejects(
    readSourceCheckout(root, t.signal, {
      required: false,
      run: missingGit,
      report: (failure) => failures.push(failure.reason),
    }),
    { code: "SOURCE_CHECKOUT_UNAVAILABLE" },
  );
  assert.deepEqual(failures, ["timeout"]);
});

test("a pinned checkout retries only inconclusive reads, not a different valid ref", async () => {
  for (const result of ["first", "second"]) {
    const attempts: string[] = [];
    const checkout = await readSourceCheckout("fixture", new AbortController().signal, {
      required: true,
      run: async (stage) => {
        attempts.push(stage);
        if (attempts.length === 1) return "false";
        return stage === "worktree" ? "true" : `refs/heads/${result}`;
      },
    });
    assert.deepEqual(checkout, { kind: "branch", value: `refs/heads/${result}` });
    assert.deepEqual(attempts, ["worktree", "worktree", "branch"]);
  }
});

test("timeouts and invalid output are bounded, classified and redacted", async () => {
  const diagnostics: unknown[] = [];
  await assert.rejects(
    readSourceCheckout("fixture", new AbortController().signal, {
      required: false,
      report: (failure) => diagnostics.push(failure),
      run: async (stage) => {
        if (stage === "worktree") return "true";
        if (diagnostics.length === 0)
          throw Object.assign(new Error("private"), { killed: true, stderr: "private" });
        return "private";
      },
    }),
    { code: "SOURCE_CHECKOUT_UNAVAILABLE" },
  );
  assert.equal(diagnostics.length, 3);
  assert.match(JSON.stringify(diagnostics), /timeout.*invalid_output/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
});

test("cancellation during retry never starts another process", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    readSourceCheckout("fixture", controller.signal, {
      required: true,
      report: () => queueMicrotask(() => controller.abort()),
      run: async () => {
        calls++;
        return "false";
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});
