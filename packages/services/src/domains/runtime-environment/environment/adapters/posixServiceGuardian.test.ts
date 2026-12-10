import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { spawn, ChildProcess } from "node:child_process";
import { POSIX_SERVICE_GUARDIAN_SOURCE } from "./posixServiceGuardianSource.js";
import { spawnPosixServiceGuardian } from "./posixServiceGuardian.js";
import { observePosixServiceGroup } from "./posixServiceGroup.js";

const nonce = "fixture-owner";
const group = 420;
const unrelated = "777 777 S";

function fixture(platform: "linux" | "darwin", ignoreTerm = false, queryFails = false) {
  const process = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const root = new EventEmitter() as EventEmitter & { pid: number };
  root.pid = 421;
  const exited = Promise.withResolvers<number>();
  const signals: Array<[number, string]> = [];
  const messages: unknown[] = [];
  const starts: unknown[][] = [];
  const timers: Array<{ callback: () => void; milliseconds: number; cleared?: boolean }> = [];
  let members = [`${group} ${group} S`, `421 ${group} S`, `422 ${group} S`, unrelated];
  Object.assign(process, {
    pid: group,
    argv: ["node", nonce],
    platform,
    env: {},
    connected: true,
    send(message: unknown, callback?: () => void) {
      messages.push(message);
      callback?.();
    },
    kill(pid: number, signal: string) {
      signals.push([pid, signal]);
      assert.equal(pid, -group, "only the guardian's still-owned group may receive signals");
      if (signal === "SIGTERM" && !ignoreTerm) members = [`${group} ${group} S`, unrelated];
      if (signal === "SIGKILL") exited.resolve(137);
    },
    exit(code: number) {
      exited.resolve(code);
    },
  });
  runInNewContext(POSIX_SERVICE_GUARDIAN_SOURCE, {
    process,
    require(name: string) {
      assert.equal(name, "node:child_process");
      return {
        spawn(...args: unknown[]) {
          starts.push(args);
          return root;
        },
        execFile(
          _file: string,
          _args: unknown,
          _options: unknown,
          callback: (...args: unknown[]) => void,
        ) {
          queueMicrotask(() =>
            callback(
              queryFails ? new Error("ps unavailable") : null,
              ["0 0 I", ...members, `499 ${group} R`].join("\n"),
            ),
          );
          return { pid: 499 };
        },
      };
    },
    setTimeout(callback: () => void, milliseconds: number) {
      const timer = { callback, milliseconds };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer: { cleared?: boolean }) {
      timer.cleared = true;
    },
  });
  const send = (message: unknown) => process.emit("message", message);
  const start = () =>
    send({
      kind: "start",
      nonce,
      argv: ["fixture-node", "fixture-server"],
      cwd: "/fixture/worktree",
      env: { FIXTURE: "frozen" },
    });
  return { process, root, exited, signals, messages, starts, timers, send, start };
}

for (const platform of ["linux", "darwin"] as const) {
  test(`${platform}: parent IPC EOF reclaims reparented grandchildren and leaves other groups alone`, async () => {
    const f = fixture(platform);
    f.start();
    f.process.emit("disconnect");
    assert.equal(await f.exited.promise, 0);
    assert.deepEqual(f.signals, [[-group, "SIGTERM"]]);
    assert.equal(f.starts.length, 1);
    assert.equal(f.timers.filter((timer) => timer.milliseconds === 1_000)[0]?.cleared, true);
  });

  test(`${platform}: actual root exit stops the group before the guardian exits`, async () => {
    const f = fixture(platform);
    f.start();
    f.root.emit("exit", 7, null);
    assert.equal(await f.exited.promise, 7);
    assert.ok(f.messages.some((message) => (message as { kind?: string }).kind === "root-exit"));
    assert.deepEqual(f.signals, [[-group, "SIGTERM"]]);
  });

  test(`${platform}: wrong nonce and repeated start cannot launch another command`, async () => {
    const f = fixture(platform);
    f.send({ kind: "start", nonce: "stale", argv: ["unexpected"], cwd: "/wrong", env: {} });
    assert.equal(f.starts.length, 0);
    f.start();
    f.start();
    f.send({ kind: "stop", nonce: "stale" });
    assert.deepEqual(f.signals, []);
    f.send({ kind: "stop", nonce });
    f.send({ kind: "stop", nonce });
    await f.exited.promise;
    assert.equal(f.starts.length, 1);
    assert.equal(f.signals.length, 1);
  });

  for (const unavailable of [false, true]) {
    test(`${platform}: TERM resistance or failed observation escalates the owned group (ps unavailable=${unavailable})`, async () => {
      const f = fixture(platform, true, unavailable);
      f.start();
      f.process.emit("disconnect");
      f.timers.find((timer) => timer.milliseconds === 1_000)!.callback();
      assert.equal(await f.exited.promise, 137);
      assert.deepEqual(f.signals, [
        [-group, "SIGTERM"],
        [-group, "SIGKILL"],
      ]);
    });
  }
}

test("Host exit verification requires a complete usable process observation", async () => {
  const query = async () => `0 0 I\n900 900 S\n421 ${group} Z\n${unrelated}\n`;
  assert.deepEqual(await observePosixServiceGroup(group, { query, observerPid: 900 }), {
    kind: "empty",
  });
  for (const output of ["", unrelated, "900 900 S\nmalformed"]) {
    assert.deepEqual(
      await observePosixServiceGroup(group, { query: async () => output, observerPid: 900 }),
      { kind: "unavailable" },
    );
  }
  assert.deepEqual(
    await observePosixServiceGroup(group, {
      query: async () => {
        throw new Error("ps unavailable");
      },
      observerPid: 900,
    }),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    await observePosixServiceGroup(group, {
      query: async () => `900 900 S\n422 ${group} S`,
      observerPid: 900,
    }),
    { kind: "active" },
  );
});

test("Host retries failed group observation after guardian close and ignores stale private messages", async () => {
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const messages: Array<{ nonce: string }> = [];
  let rootExits = 0;
  let observation: "unavailable" | "active" | "empty" = "unavailable";
  Object.assign(child, {
    pid: group,
    connected: true,
    send(message: { nonce: string }, callback: () => void) {
      messages.push(message);
      callback();
    },
  });
  const guardian = spawnPosixServiceGuardian(
    {
      argv: ["fixture"],
      cwd: "/fixture",
      env: {},
      onRootExit() {
        rootExits++;
      },
    },
    {
      spawn: (() => child as unknown as ChildProcess) as typeof spawn,
      observe: async () => ({ kind: observation }),
    },
  );
  child.emit("message", { kind: "root-exit", nonce: "stale" });
  child.emit("message", { kind: "root-exit", nonce: messages[0]!.nonce, extra: true });
  assert.equal(rootExits, 0);
  child.emit("message", { kind: "root-exit", nonce: messages[0]!.nonce });
  child.emit("message", { kind: "root-exit", nonce: messages[0]!.nonce });
  assert.equal(rootExits, 1);
  child.emit("close");
  assert.equal(await guardian.confirmStopped(), false);
  observation = "active";
  assert.equal(await guardian.confirmStopped(), false);
  observation = "empty";
  assert.equal(await guardian.confirmStopped(), true);
});
