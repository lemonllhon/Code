import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceExecutableRunner, type ExecutablePorts } from "./workspaceExecutable.js";

const workspacePath = "C:\\工作区\\demo";
const path = workspacePath + "\\bin\\app & demo.EXE";
const request = { workspacePath, path };

function fixture(overrides: Partial<ExecutablePorts> = {}) {
  const confirmations: string[] = [];
  const launches: string[] = [];
  const roots = new Set([workspacePath]);
  const ports: ExecutablePorts = {
    platform: "win32",
    currentRoots: () => roots,
    worktreeOrigin: async () => null,
    realpath: async (value) => value,
    fileIdentity: async () => "first",
    confirm: async (_id, file) => {
      confirmations.push(file);
      return true;
    },
    launch: async (file) => {
      launches.push(file);
    },
    ...overrides,
  };
  return { run: createWorkspaceExecutableRunner(ports), confirmations, launches, roots };
}

test("only an explicit confirmation launches the canonical local program once", async () => {
  const resolved = workspacePath + "\\bin\\actual.exe";
  const f = fixture({ realpath: async (value) => (value === path ? resolved : value) });
  assert.equal(await f.run(1, { workspacePath, path: path.replaceAll("\\", "/") }), "started");
  assert.deepEqual(f.confirmations, [resolved]);
  assert.deepEqual(f.launches, [resolved]);
  const canceled = fixture({ confirm: async () => false });
  assert.equal(await canceled.run(1, request), "canceled");
  assert.deepEqual(canceled.launches, []);
});

test("rejects malformed, remote, ambiguous and non-program targets before confirmation", async () => {
  const f = fixture();
  for (const invalid of [
    null,
    { ...request, args: [] },
    { ...request, workspaceIdentity: "remote:fixture" },
    { ...request, remoteSessionId: "session" },
    { ...request, path: "\\\\host\\share\\app.exe" },
    { ...request, path: "\\\\?\\C:\\app.exe" },
    { ...request, path: "C:relative.exe" },
    ...[
      "../app.exe",
      "bin/./app.exe",
      "a.txt:app.exe",
      "app.exe ",
      "app.exe.lnk",
      "NUL.exe",
      "f. /app.exe",
      "x\u202egnp.exe",
      "bad\u0000app.exe",
      "app.exe --test",
    ].map((file) => ({ ...request, path: workspacePath + "/" + file })),
    { ...request, path: workspacePath + "-other\\app.exe" },
    { workspacePath: "D:\\other", path: "D:\\other\\app.exe" },
  ]) {
    assert.equal(await f.run(1, invalid), "failed", JSON.stringify(invalid));
  }
  assert.deepEqual(f.confirmations, []);
  assert.deepEqual(f.launches, []);
});

test("uses the requesting window's local projects and persisted worktree origin only", async () => {
  const f = fixture({
    worktreeOrigin: async (root) => (root === "D:\\tree" ? workspacePath : null),
  });
  const tree = { workspacePath: "D:\\tree", path: "D:\\tree\\bin\\app.exe" };
  assert.equal(await f.run(1, tree), "started");
  f.roots.clear();
  assert.equal(await f.run(1, tree), "failed");
  assert.deepEqual(f.launches, [tree.path]);
});

test("a missing file, directory, resolved escape or non-Windows host cannot prompt", async () => {
  for (const ports of [
    { platform: "linux" },
    { fileIdentity: async () => null },
    {
      realpath: async () => {
        throw new Error("ENOENT");
      },
    },
    { realpath: async (value: string) => (value === path ? "C:\\outside\\app.exe" : value) },
    {
      realpath: async (value: string) =>
        value === path ? workspacePath + "\\bin\\not-an-exe.cmd" : value,
    },
    { realpath: async (value: string) => (value === workspacePath ? "D:\\redirect" : value) },
  ] satisfies Partial<ExecutablePorts>[]) {
    const f = fixture(ports);
    assert.equal(await f.run(1, request), "failed");
    assert.deepEqual(f.confirmations, []);
    assert.deepEqual(f.launches, []);
  }
});

test("revalidates authorization and identity after the dialog, never retries a failure", async () => {
  let changed = false;
  const replaced = fixture({
    fileIdentity: async () => (changed ? "second" : "first"),
    confirm: async () => (changed = true),
  });
  assert.equal(await replaced.run(1, request), "failed");
  assert.deepEqual(replaced.launches, []);
  let linked = path;
  const redirected = fixture({
    realpath: async (value) => (value === path ? linked : value),
    confirm: async () => {
      linked = workspacePath + "\\bin\\changed.exe";
      return true;
    },
  });
  assert.equal(await redirected.run(1, request), "failed");
  assert.deepEqual(redirected.launches, []);
  const closed = fixture({
    confirm: async () => {
      closed.roots.clear();
      return true;
    },
  });
  assert.equal(await closed.run(1, request), "failed");
  assert.deepEqual(closed.launches, []);
  let attempts = 0;
  const failed = fixture({
    launch: async () => {
      attempts++;
      throw new Error("EACCES");
    },
  });
  assert.equal(await failed.run(1, request), "failed");
  assert.equal(attempts, 1);
});

test("only one confirmation per window, canceled requests can be retried manually", async () => {
  const answer = Promise.withResolvers<boolean>();
  let prompts = 0;
  const f = fixture({ confirm: async () => (++prompts === 1 ? answer.promise : true) });
  const first = f.run(1, request);
  assert.equal(await f.run(1, request), "canceled");
  answer.resolve(false);
  assert.equal(await first, "canceled");
  assert.equal(await f.run(1, request), "started");
  assert.equal(prompts, 2);
  assert.deepEqual(f.launches, [path]);
});
