import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { IRemoteBackend, StdioStream } from "./backend.js";
import { createCloseEventController } from "./closeEvent.js";
import { acquireRemoteDeployLock, withRemoteDeployLock } from "./remoteDeployLock.js";
import { createRemoteDeployLockStderrReporter } from "./remoteDeployLockScript.js";

async function fixture(t: TestContext, ignoreDestroy = false) {
  const root = await mkdtemp(join(tmpdir(), "lcode-deploy-lock-"));
  const children: ChildProcessWithoutNullStreams[] = [];
  const streams: StdioStream[] = [];
  const closed: Promise<number>[] = [];
  let onStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    onStarted = resolve;
  });
  let disposeCalls = 0;
  const backend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exists: async (path) =>
      access(path).then(
        () => true,
        () => false,
      ),
    readFile: (path) => readFile(path, "utf8"),
    upload: async () => assert.fail("lock must not upload"),
    dispose: () => {
      disposeCalls++;
    },
    exec: async (command) => {
      // Windows 的 Git Bash argv 重组会破坏长八进制命令；落盘后执行相同 POSIX 内容。
      const script = join(root, `exec-${children.length}.sh`);
      await writeFile(script, command);
      const child = spawn("bash", ["--noprofile", "--norc", script], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      children.push(child);
      const pipes = [child.stdin, child.stdout, child.stderr];
      const destroyMethods = pipes.map((pipe) => pipe.destroy.bind(pipe));
      const close = createCloseEventController();
      const completed = once(child, ignoreDestroy ? "exit" : "close").then(async ([code]) => {
        if (ignoreDestroy) {
          // 代理流 close 丢失不等于远端进程还活着；验证 exit 后恢复测试自己的管道回收。
          for (const [index, pipe] of pipes.entries()) {
            pipe.destroy = destroyMethods[index]!;
            pipe.destroy();
          }
        }
        await rm(script, { force: true });
        close.fire(code ?? 1);
        return code ?? 1;
      });
      closed.push(completed);
      if (ignoreDestroy) {
        // 模拟本机销毁代理流没有送达远端；必须由远端自己的 deadline 结束等待。
        child.stdin.destroy = () => child.stdin;
        child.stdout.destroy = () => child.stdout;
        child.stderr.destroy = () => child.stderr;
        child.stdin.end = (() => child.stdin) as typeof child.stdin.end;
      }
      const stream = {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        onClose: close.event,
      };
      streams.push(stream);
      onStarted();
      return stream;
    },
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || !child.pid) continue;
      if (process.platform === "win32") {
        const stop = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        await once(stop, "exit");
      } else child.kill("SIGTERM");
    }
    await rm(root, { recursive: true, force: true });
  });
  return { root, backend, streams, closed, started, disposeCalls: () => disposeCalls };
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        // 原因：POSIX 锁超时以整秒 $(date +%s)+sleep 1 结算，在 Windows MSYS2 高并发下进程启动与子壳调度可达 3s+（实测曾达 3261ms），放宽到 10s 仍可拦截死循环同时消除负载抖动。
        timer = setTimeout(() => reject(new Error("remote lock process did not exit")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("a cancelled waiter exits its remote script without touching another owner or the shared backend", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await mkdir(lockDir);
  await writeFile(join(lockDir, "owner"), "other-deployment");
  const acquiring = acquireRemoteDeployLock(f.backend, { lockDir, acquireTimeoutMs: 5000 });
  // exec 返回前已记录 stream；让 stdin EOF 在等锁阶段送达，而非等到 acquired。
  await f.started;
  f.streams[0]!.stdin.end();
  await bounded(assert.rejects(acquiring));
  await bounded(f.closed[0]!);
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "other-deployment");
  assert.equal(f.disposeCalls(), 0);
  assert.deepEqual(await readdir(f.root), [".deploy.lock"]);
});

test("remote acquisition deadline stops a waiter even when local stream destruction is lost", async (t) => {
  const f = await fixture(t, true);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await mkdir(lockDir);
  await writeFile(join(lockDir, "owner"), "other-deployment");
  await assert.rejects(
    acquireRemoteDeployLock(f.backend, {
      lockDir,
      ownerToken: "waiting-request",
      acquireTimeoutMs: 40,
    }),
    /timed out.*waiter=waiting-request.*check for an ongoing remote deployment/,
  );
  await bounded(f.closed[0]!);
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "other-deployment");
  assert.equal(f.disposeCalls(), 0);
  assert.deepEqual(await readdir(f.root), [".deploy.lock"]);
});

test("a non-directory at the lock path is reported without moving or deleting it", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await writeFile(lockDir, "not a lock");
  await assert.rejects(
    acquireRemoteDeployLock(f.backend, { lockDir, acquireTimeoutMs: 5000 }),
    /lock path exists but is not a directory/,
  );
  assert.equal(await readFile(lockDir, "utf8"), "not a lock");
});

test("a lock owner releases on stdin EOF and normal release is idempotent without orphan heartbeats", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  const ended = await acquireRemoteDeployLock(f.backend, { lockDir });
  f.streams[0]!.stdin.end();
  await bounded(f.closed[0]!);
  await ended.release();
  assert.deepEqual(await readdir(f.root), []);
  const handle = await acquireRemoteDeployLock(f.backend, { lockDir });
  await bounded(Promise.all([handle.release(), handle.release()]));
  assert.deepEqual(await readdir(f.root), []);
});

test("concurrent deployments acquire only after the previous owner releases its install-root lock", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  const first = await acquireRemoteDeployLock(f.backend, { lockDir });
  const pending = acquireRemoteDeployLock(f.backend, { lockDir });
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), first.ownerToken);
  await first.release();
  const second = await bounded(pending);
  assert.notEqual(second.ownerToken, first.ownerToken);
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), second.ownerToken);
  await second.release();
  assert.deepEqual(await readdir(f.root), []);
});

test("half-open connection without client heartbeats self-expires and removes the remote lock", async (t) => {
  const f = await fixture(t, true);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  const handle = await acquireRemoteDeployLock(f.backend, {
    lockDir,
    ownerToken: "half-open-owner",
    heartbeatIntervalMs: 60_000,
    holderLeaseSeconds: 2,
    staleSeconds: 5,
  });
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "half-open-owner");
  // 不关闭 stdin、也不发送心跳，模拟远端 sshd 处于半开 TCP 连接且未收到 EOF。
  const exitCode = await bounded(f.closed[0]!);
  assert.notEqual(exitCode, 0);
  assert.deepEqual(await readdir(f.root), []);
  await assert.rejects(handle.release(), /already exited/);
});

test("active client heartbeats keep the lock alive past the lease window and block concurrent waiters", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  const owner = await acquireRemoteDeployLock(f.backend, {
    lockDir,
    ownerToken: "live-owner",
    heartbeatIntervalMs: 300,
    holderLeaseSeconds: 2,
    staleSeconds: 3,
  });
  try {
    // 等待方超时窗口跨越单个 lease 周期；持续心跳必须维持锁目录有效且不被抢占。
    await assert.rejects(
      acquireRemoteDeployLock(f.backend, {
        lockDir,
        ownerToken: "blocked-waiter",
        acquireTimeoutMs: 3200,
        holderLeaseSeconds: 2,
        staleSeconds: 3,
      }),
      /timed out.*waiter=blocked-waiter.*existing lock directory observed/,
    );
    await bounded(f.closed[1]!);
    assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "live-owner");
  } finally {
    await bounded(owner.release());
  }
  await bounded(f.closed[0]!);
  assert.deepEqual(await readdir(f.root), []);
});

test("waiter reclaims an orphaned stale lock directory within a single acquisition attempt", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await mkdir(lockDir);
  const ownerPath = join(lockDir, "owner");
  await writeFile(ownerPath, "dead-sigkill-owner");
  const staleDate = new Date(Date.now() - 10_000);
  await utimes(ownerPath, staleDate, staleDate);
  await utimes(lockDir, staleDate, staleDate);

  const handle = await bounded(
    acquireRemoteDeployLock(f.backend, {
      lockDir,
      ownerToken: "recovered-owner",
      acquireTimeoutMs: 5000,
      holderLeaseSeconds: 10,
      staleSeconds: 3,
    }),
  );
  assert.equal(await readFile(ownerPath, "utf8"), "recovered-owner");
  await bounded(handle.release());
  await bounded(f.closed[0]!);
  assert.deepEqual(await readdir(f.root), []);
});

test("abort signal cancels lock waiting without disturbing another owner and releases held lock cleanly", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await mkdir(lockDir);
  await writeFile(join(lockDir, "owner"), "other-active-owner");

  const waitAbort = new AbortController();
  const waiting = acquireRemoteDeployLock(f.backend, {
    lockDir,
    ownerToken: "aborted-waiter",
    acquireTimeoutMs: 10_000,
    signal: waitAbort.signal,
  });
  await f.started;
  const cancelError = Object.assign(new Error("远程连接已取消"), { name: "AbortError" });
  waitAbort.abort(cancelError);
  await assert.rejects(waiting, (error) => error === cancelError);
  await bounded(f.closed[0]!);
  assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "other-active-owner");
  await rm(lockDir, { recursive: true, force: true });

  const holdAbort = new AbortController();
  await assert.rejects(
    withRemoteDeployLock(
      f.backend,
      {
        lockDir,
        ownerToken: "aborted-holder",
        signal: holdAbort.signal,
      },
      async () => {
        assert.equal(await readFile(join(lockDir, "owner"), "utf8"), "aborted-holder");
        holdAbort.abort(cancelError);
        throw cancelError;
      },
    ),
    (error) => error === cancelError,
  );
  await bounded(f.closed[1]!);
  assert.deepEqual(await readdir(f.root), []);
});

test("lock contention and stale-lock recovery emit live console logs without exposing another owner token", async (t) => {
  const f = await fixture(t);
  const lockDir = join(f.root, ".deploy.lock").replaceAll("\\", "/");
  await mkdir(lockDir);
  const ownerPath = join(lockDir, "owner");
  await writeFile(ownerPath, "secret-other-owner-token");
  const staleDate = new Date(Date.now() - 10_000);
  await utimes(ownerPath, staleDate, staleDate);
  await utimes(lockDir, staleDate, staleDate);

  const warns: string[] = [];
  const logs: string[] = [];
  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = (...args: unknown[]) => warns.push(args.map(String).join(" "));
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  try {
    const handle = await bounded(
      acquireRemoteDeployLock(f.backend, {
        lockDir,
        ownerToken: "observing-waiter",
        acquireTimeoutMs: 5000,
        holderLeaseSeconds: 10,
        staleSeconds: 3,
      }),
    );
    await bounded(handle.release());
    await bounded(f.closed[0]!);
  } finally {
    console.warn = origWarn;
    console.log = origLog;
  }

  assert.equal(warns.filter((line) => line.includes("existing lock directory observed")).length, 1);
  assert.ok(warns.some((line) => line.includes("stale lock recovery (3s)")));
  assert.ok(warns.some((line) => line.includes("reclaimed stale lock directory")));
  assert.ok(logs.some((line) => line.includes("acquired lock") && line.includes("after waiting")));
  assert.ok(warns.every((line) => !line.includes("secret-other-owner-token")));
  assert.ok(logs.every((line) => !line.includes("secret-other-owner-token")));
});

test("deploy-lock stderr reporter handles split chunks and reports contention only once", () => {
  const warns: string[] = [];
  const reporter = createRemoteDeployLockStderrReporter({
    lockDir: "~/.lcode/server/.deploy.lock",
    staleSeconds: 90,
    onWarn: (message) => warns.push(message),
  });
  reporter.push("[deploy-lock] existing lock ");
  assert.equal(warns.length, 0);
  assert.equal(reporter.hasObservedContention(), false);
  reporter.push("directory observed\n[deploy-lock] existing lock directory observed\n");
  assert.equal(warns.length, 1);
  assert.equal(reporter.hasObservedContention(), true);
  assert.match(warns[0]!, /~\/\.lcode\/server\/\.deploy\.lock.*90s/);
  reporter.push("[deploy-lock] stale lock directory reclaimed\n");
  assert.equal(warns.length, 2);
  assert.match(warns[1]!, /reclaimed stale lock directory/);
});
