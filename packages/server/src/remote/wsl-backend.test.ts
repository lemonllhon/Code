import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildWslArgs, WSLBackend } from "./wsl-backend.js";
import { quotePosixShellArg } from "./posixShell.js";

class Child extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill() {
    this.emit("close", 1);
    return true;
  }
}

test("WSL directly executes argv without a default-shell parse", () => {
  const source = 'v=$(printf %s "$HOME"); printf "%s\\n" "$v"\nprintf %s \'$literal\'';
  assert.deepEqual(buildWslArgs(["/bin/sh", "-c", source], "Test Distro", "root"), [
    "-d",
    "Test Distro",
    "-u",
    "root",
    "--exec",
    "/bin/sh",
    "-c",
    source,
  ]);
});

// 这里只模拟 transport 和用户身份，不把 Windows 当前 UID 冒充 Linux root/普通用户。
for (const user of ["root", "tester"]) {
  test(
    `WSL ${user}: file IO uses selected user without UNC, login shell or local Shell`,
    {
      skip: process.platform !== "win32",
    },
    async (t) => {
      const calls: string[][] = [];
      const uncPaths: string[] = [];
      const uploads: Buffer[] = [];
      const home = user === "root" ? "/root" : "/home/tester space ' 中文";
      const remote = `${home}/.lcode/server/data ' 中文`;
      let denied = false;
      let abortOnSpawn: AbortController | undefined;
      for (const method of ["access", "mkdir", "copyFile", "readFile"] as const) {
        const original = fs[method];
        t.mock.method(fs, method, (...args: unknown[]) => {
          if (args.some((arg) => typeof arg === "string" && arg.startsWith("\\\\"))) {
            uncPaths.push(String(args[0]));
            return Promise.reject(new Error("UNC uses a different default user"));
          }
          return Reflect.apply(original, fs, args);
        });
      }
      t.mock.method(
        cp,
        "execFile",
        (
          _file: string,
          args: string[],
          _options: unknown,
          callback: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
        ) => {
          calls.push(args);
          const child = new Child();
          queueMicrotask(() => {
            const command = args.at(-1) ?? "";
            const output =
              args[0] === "-l"
                ? "* TestDistro  Running  2\n"
                : args[0] === "--status"
                  ? ""
                  : command.includes("WSL_DISTRO_NAME")
                    ? `TestDistro\n${user}\n${home}`
                    : command.startsWith("test -f")
                      ? "OK"
                      : "remote contents 中文";
            callback(
              denied ? new Error("denied") : null,
              Buffer.from(output),
              Buffer.from(denied ? "Permission denied" : ""),
            );
            child.emit("close", denied ? 1 : 0);
          });
          return child;
        },
      );
      const children: Child[] = [];
      t.mock.method(cp, "spawn", (_file: string, args: string[]) => {
        calls.push(args);
        const child = new Child();
        children.push(child);
        const chunks: Buffer[] = [];
        child.stdin.on("data", (data: Buffer) => chunks.push(data));
        child.stdin.on("finish", () => {
          uploads.push(Buffer.concat(chunks));
          if (denied) child.stderr.write("Permission denied");
          child.stdout.end();
          child.stderr.end();
          child.emit("close", denied ? 1 : 0);
        });
        queueMicrotask(() => {
          abortOnSpawn?.abort();
          child.emit("spawn");
        });
        return child;
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });
      const directory = await fs.mkdtemp(join(tmpdir(), "lcode-wsl-identity-"));
      t.after(() => fs.rm(directory, { recursive: true, force: true }));
      const local = join(directory, "data");
      const bytes = Buffer.from([0, 255, 10, 13, 39, 36]);
      await fs.writeFile(local, bytes);
      const backend = new WSLBackend({ kind: "wsl", distro: "TestDistro", user });
      t.after(() => backend.disposeAndWait({ graceTimeoutMs: 0, killWaitTimeoutMs: 0 }));
      assert.deepEqual(await backend.resolveIdentity(), { distro: "TestDistro", user });
      await backend.upload(local, "~/.lcode/server/data ' 中文");
      const progress: number[] = [];
      await backend.upload(local, "~/.lcode/server/data ' 中文", {
        signal: new AbortController().signal,
        onProgress: ({ uploadedBytes }) => progress.push(uploadedBytes),
      });
      assert.deepEqual(uploads, [bytes, bytes]);
      assert.equal(progress.at(-1), bytes.length);
      assert.equal(await backend.exists("~/.lcode/server/data ' 中文"), true);
      assert.equal(await backend.readFile("~/.lcode/server/data ' 中文"), "remote contents 中文");
      for (const event of ["exit", "close"]) {
        const stream = await backend.exec("fixture");
        const child = children.at(-1)!;
        const code = new Promise<number>((resolve) => stream.onClose(resolve));
        if (event === "exit") child.emit("exit", null, "SIGTERM");
        child.emit("close", null, "SIGTERM");
        assert.equal(await code, -1, "WSL signal must not report a successful command");
      }
      assert.deepEqual(uncPaths, [], "all file operations must use the selected exec user");
      for (const args of calls.filter((args) => args[0] === "-d")) {
        assert.equal(args.length, 8);
        assert.deepEqual(args.slice(0, 7), [
          "-d",
          "TestDistro",
          "-u",
          user,
          "--exec",
          "/bin/sh",
          "-c",
        ]);
      }
      assert.ok(calls.some((args) => args.at(-1) === `cat ${quotePosixShellArg(remote)}`));
      denied = true;
      assert.equal(await backend.exists("~/.lcode/server/missing"), false);
      await assert.rejects(backend.readFile("~/.lcode/server/denied"), /Permission denied/);
      await assert.rejects(backend.upload(local, "~/.lcode/server/denied"), /Permission denied/);
      const canceled = new AbortController();
      canceled.abort();
      await assert.rejects(
        backend.upload(local, "~/.lcode/server/canceled", { signal: canceled.signal }),
        /canceled/,
      );
      denied = false;
      abortOnSpawn = new AbortController();
      await assert.rejects(
        backend.upload(local, "~/.lcode/server/racing-cancel", {
          signal: abortOnSpawn.signal,
        }),
        /canceled/,
      );
    },
  );
}
