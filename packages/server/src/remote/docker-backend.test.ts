import assert from "node:assert/strict";
import test, { mock, type TestContext } from "node:test";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DockerBackend } from "./docker-backend.js";
import { quotePosixShellArg } from "./posixShell.js";

const fullId = "123456789abc" + "d".repeat(52);
class Child extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    this.emit("close", 1);
    return true;
  }
}
function fixture(t: TestContext, homeDir = "/home/tester") {
  const calls: string[][] = [];
  const streams: Child[] = [];
  const commands: Child[] = [];
  let holdCommands = false;
  const containers = [{ ID: fullId, Names: "test-container", State: "running" }];
  mock.method(
    cp,
    "execFile",
    (
      _command: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      calls.push(args);
      const child = new Child();
      commands.push(child);
      if (!holdCommands)
        queueMicrotask(() => {
          const stdout =
            args[0] === "ps"
              ? containers
                  .map((container) =>
                    JSON.stringify({
                      ...container,
                      ID: args.includes("--no-trunc") ? container.ID : container.ID.slice(0, 12),
                    }),
                  )
                  .join("\n")
              : args[0] === "version"
                ? "1.0"
                : args.at(-1)?.includes("uname -s")
                  ? "Linux"
                  : args.at(-1)?.includes("uname -m")
                    ? "x86_64"
                    : homeDir;
          callback(null, stdout, "");
          child.emit("close", 0);
        });
      else child.once("close", () => callback(new Error("cancelled child"), "", ""));
      return child;
    },
  );
  mock.method(cp, "spawn", (_command: string, args: string[]) => {
    calls.push(args);
    const child = new Child();
    streams.push(child);
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  return {
    calls,
    streams,
    commands,
    containers,
    hold: () => {
      holdCommands = true;
    },
  };
}

test("Docker exec signals cannot report success via exit or close", async (t) => {
  const { streams } = fixture(t);
  const backend = new DockerBackend({ kind: "docker", container: "test-container" });
  t.after(() => backend.disposeAndWait({ graceTimeoutMs: 0, killWaitTimeoutMs: 0 }));
  for (const event of ["exit", "close"]) {
    const stream = await backend.exec("fixture");
    const child = streams.at(-1)!;
    const code = new Promise<number>((resolve) => stream.onClose(resolve));
    if (event === "exit") child.emit("exit", null, "SIGTERM");
    child.emit("close", null, "SIGTERM");
    assert.equal(await code, -1);
  }
});

// 用户/HOME 是 transport fixture；真实 UID/文件 owner 由原生矩阵验收。
for (const user of ["root", "tester"]) {
  test(`Docker ${user}: bootstrap and file IO keep the container user without login or override`, async (t) => {
    const home = user === "root" ? "/root" : "/home/tester space ' 中文";
    const { calls, streams } = fixture(t, home);
    const directory = await mkdtemp(join(tmpdir(), "lcode-docker-user-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const local = join(directory, "bytes");
    const bytes = Buffer.from([0, 255, 10, 13, 39, 36]);
    await writeFile(local, bytes);
    const backend = new DockerBackend({ kind: "docker", container: "test-container" });
    t.after(() => backend.disposeAndWait!({ graceTimeoutMs: 0, killWaitTimeoutMs: 0 }));
    await backend.readFile("~/.lcode/server/data ' 中文");
    await backend.exists("~/.lcode/server/data ' 中文");
    const upload = backend.upload(local, "~/.lcode/server/data ' 中文");
    while (!streams[0]) await new Promise<void>((resolve) => setImmediate(resolve));
    const child = streams[0]!;
    const chunks: Buffer[] = [];
    child.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stdin.on("finish", () => child.emit("close", 0));
    await upload;
    assert.deepEqual(Buffer.concat(chunks), bytes);
    const execs = calls.filter((args) => args[0] === "exec");
    assert.ok(execs.length > 3);
    for (const args of execs) {
      assert.deepEqual(args.slice(0, 5), ["exec", "-i", "test-container", "/bin/sh", "-c"]);
      assert.equal(args.includes("--user"), false);
    }
    assert.ok(
      execs.some(
        (args) => args.at(-1) === `cat ${quotePosixShellArg(`${home}/.lcode/server/data ' 中文`)}`,
      ),
    );
  });
}

test("Docker resolves names, full IDs and unique prefixes using full daemon IDs", async (t) => {
  const { calls } = fixture(t);
  for (const container of ["test-container", fullId, fullId.slice(0, 12), fullId.slice(0, 20)]) {
    const backend = new DockerBackend({ kind: "docker", container });
    assert.deepEqual(await backend.detect(), { platform: "linux", arch: "x64" });
    backend.dispose();
  }
  assert.ok(calls.filter((args) => args[0] === "ps").every((args) => args.includes("--no-trunc")));
});
test("Docker rejects ambiguous ID prefixes and stopped containers", async (t) => {
  const { containers } = fixture(t);
  containers.push({ ID: "123456789abc" + "e".repeat(52), Names: "second", State: "running" });
  await assert.rejects(
    new DockerBackend({ kind: "docker", container: "123456789abc" }).detect(),
    /多个|歧义/,
  );
  containers[0]!.State = "exited";
  await assert.rejects(
    new DockerBackend({ kind: "docker", container: "test-container" }).detect(),
    /未运行/,
  );
});
test("Docker disposal ends and waits only its own exec child; new commands are fenced", async (t) => {
  const { streams, calls } = fixture(t);
  const first = new DockerBackend({ kind: "docker", container: "test-container" });
  const other = new DockerBackend({ kind: "docker", container: "test-container" });
  await first.exec("long-command");
  await other.exec("other-command");
  assert.ok(first.disposeAndWait, "Docker needs a process cleanup barrier");
  await first.disposeAndWait({ graceTimeoutMs: 0, killWaitTimeoutMs: 20 });
  assert.equal(streams[0]!.stdin.writableEnded, true);
  assert.equal(streams[0]!.killed, true);
  assert.equal(streams[1]!.killed, false);
  const before = calls.length;
  await assert.rejects(first.exec("late-command"), /释放/);
  assert.equal(calls.length, before);
  await other.disposeAndWait!({ graceTimeoutMs: 0, killWaitTimeoutMs: 20 });
});
test("Docker disposal cancels an owned discovery process before another command can spawn", async (t) => {
  const { commands, calls, hold } = fixture(t);
  hold();
  const backend = new DockerBackend({ kind: "docker", container: "test-container" });
  const detecting = backend.detect();
  const rejected = assert.rejects(detecting);
  assert.ok(backend.disposeAndWait, "discovery must participate in cleanup");
  await backend.disposeAndWait({ graceTimeoutMs: 0, killWaitTimeoutMs: 20 });
  await rejected;
  assert.ok(commands[0]!.killed);
  assert.equal(calls.length, 1);
});

test("Docker disposal waits for closed stdio even after a child error", async (t) => {
  const { streams } = fixture(t);
  const backend = new DockerBackend({ kind: "docker", container: "test-container" });
  await backend.exec("long-command");
  streams[0]!.emit("error", new Error("child operation failed"));
  let finished = false;
  const disposing = backend.disposeAndWait({ graceTimeoutMs: 1_000 }).then(() => {
    finished = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(finished, false, "error is not a stdio close receipt");
  } finally {
    streams[0]!.emit("close", 1);
    await disposing;
  }
});
