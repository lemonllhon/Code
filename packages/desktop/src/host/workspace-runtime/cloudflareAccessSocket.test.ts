import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { openCloudflareAccessSocket } from "./cloudflareAccessSocket.js";

const target = { host: "ssh.fixture.invalid", port: 2222 };
const findExecutable = async () => process.execPath;

test("lookup skips relative, project and package-manager bins, using an absolute installation", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-access-lookup-"));
  const previous = { cwd: process.cwd(), path: process.env["PATH"] };
  const project = join(root, "workspace");
  const packageBin = join(root, "node_modules", ".bin");
  const installation = join(root, "installed");
  const name = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  try {
    for (const dir of [project, packageBin, installation]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, name), "fixture", { mode: 0o755 });
    }
    process.chdir(project);
    process.env["PATH"] = [".", project, packageBin, installation].join(delimiter);
    let selected: string | undefined;
    await assert.rejects(
      openCloudflareAccessSocket(target, new AbortController().signal, {
        spawnProcess(executable) {
          selected = executable;
          throw new Error("do not execute a test file");
        },
      }),
      /无法启动 cloudflared/,
    );
    assert.equal(selected, await realpath(join(installation, name)));
  } finally {
    process.chdir(previous.cwd);
    if (previous.path === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previous.path;
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid hostnames fail before looking for cloudflared", async () => {
  const signal = new AbortController().signal;
  for (const host of ["", "-x", "x..y", "x y", "x\ny", "x:22", "x@y", "x/y", "x;echo", "%h"]) {
    await assert.rejects(
      openCloudflareAccessSocket({ ...target, host }, signal, {
        findExecutable: () => assert.fail("invalid host reached executable lookup"),
      }),
      /主机名/,
    );
  }
});

test("missing cloudflared and spawn errors are actionable without exposing paths", async () => {
  const signal = new AbortController().signal;
  await assert.rejects(
    openCloudflareAccessSocket(target, signal, { findExecutable: async () => undefined }),
    /安装.*cloudflared/i,
  );
  await assert.rejects(
    openCloudflareAccessSocket(target, signal, {
      findExecutable: async () => join(process.execPath, "secret", "cloudflared"),
    }),
    (error: Error) => {
      assert.doesNotMatch(String(error.stack), /secret|fixture/);
      assert.equal(error.cause, undefined);
      return /cloudflared/i.test(error.message);
    },
  );
});

test("an abort during executable lookup cannot launch a late child", async () => {
  const controller = new AbortController();
  await assert.rejects(
    openCloudflareAccessSocket(target, controller.signal, {
      findExecutable: async () => {
        controller.abort();
        return process.execPath;
      },
      spawnProcess: () => assert.fail("aborted before spawn"),
    }),
    /取消|abort/i,
  );
});

for (const release of ["abort", "destroy"] as const) {
  test(
    `fixed argv, binary duplex and child cleanup on ${release}`,
    { timeout: 10_000 },
    async (t) => {
      const controller = new AbortController();
      let exited!: Promise<unknown>;
      let program: string | undefined;
      let argv: readonly string[] | undefined;
      const socket = await openCloudflareAccessSocket(target, controller.signal, {
        findExecutable,
        spawnProcess: (executable, args, options) => {
          program = executable;
          argv = args;
          assert.equal(options.shell, false);
          assert.equal(options.cwd, homedir());
          assert.deepEqual(options.stdio, ["pipe", "pipe", "ignore"]);
          const child = spawn(
            process.execPath,
            ["-e", "process.stdin.pipe(process.stdout)"],
            options,
          );
          exited = once(child, "close");
          t.after(async () => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            await exited;
          });
          return child;
        },
      });
      assert.equal(program, process.execPath);
      assert.deepEqual(argv, ["access", "ssh", "--hostname", target.host]);
      assert.equal(socket.isPaused(), true);
      const bytes = Buffer.from([0, 255, 123, 10]);
      const echoed = once(socket, "data");
      socket.write(bytes);
      socket.resume();
      assert.deepEqual((await echoed)[0], bytes);
      if (release === "abort") controller.abort();
      else socket.destroy();
      await exited;
      assert.equal(socket.destroyed, true);
    },
  );
}

test(
  "early process exit reports an Access error without stderr or login URLs",
  { timeout: 10_000 },
  async (t) => {
    const socket = await openCloudflareAccessSocket(target, new AbortController().signal, {
      findExecutable,
      spawnProcess: (_, __, options) => {
        const child = spawn(
          process.execPath,
          ["-e", "process.stderr.write('https://secret.invalid'); process.exit(1)"],
          options,
        );
        const closed = once(child, "close");
        t.after(async () => {
          await closed;
        });
        return child;
      },
    });
    const [error] = await once(socket, "error");
    assert.match(error.message, /Cloudflare Access/);
    assert.doesNotMatch(String(error.stack), /secret|fixture/);
    assert.equal(error.cause, undefined);
    assert.equal(socket.destroyed, true);
  },
);
