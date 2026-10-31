import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ssh2, { type Connection } from "ssh2";
import { SSHBackend } from "./ssh-backend.js";
import { quotePosixShellArg } from "./posixShell.js";
import { waitForClose } from "./deployShared.js";

// 真实 SSH 协议与 POSIX Shell，认证用户名/HOME 是 fixture，不声称切换了宿主 OS UID。
for (const user of ["root", "tester"]) {
  test(
    `SSH ${user}: authenticated user owns one exec upload/read/command path`,
    { timeout: 20_000 },
    async (t) => {
      t.mock.method(console, "log", () => {});
      t.mock.method(console, "warn", () => {});
      const root = await mkdtemp(join(tmpdir(), "lcode-ssh-user-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const home = join(root, `${user} space ' 中文`);
      await mkdir(home);
      const shellHome = home
        .replaceAll("\\", "/")
        .replace(/^([A-Za-z]):/u, (_match, drive: string) => `/${drive.toLowerCase()}`);
      const commands: string[] = [];
      const clients = new Set<Connection>();
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      });
      const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
        clients.add(client);
        client.on("error", () => {});
        client.on("close", () => clients.delete(client));
        client.on("authentication", (context) => {
          assert.equal(context.username, user);
          context.accept();
        });
        client.on("ready", () =>
          client.on("session", (accept) => {
            const session = accept();
            // 主动拒绝 SFTP，覆盖既有 exec-only fallback，仍必须复用同一个认证账号。
            session.on("sftp", (_accept, reject) => reject());
            session.on("exec", (acceptExec, _reject, info) => {
              const channel = acceptExec();
              commands.push(info.command);
              void (async () => {
                const script = join(root, `command-${commands.length}.sh`);
                await writeFile(script, info.command);
                const child = spawn("bash", ["--noprofile", "--norc", script], {
                  env: { ...process.env, HOME: shellHome },
                  windowsHide: true,
                  stdio: "pipe",
                });
                channel.pipe(child.stdin);
                child.stdout.pipe(channel, { end: false });
                child.stderr.pipe(channel.stderr, { end: false });
                child.on("error", () => {
                  channel.exit(127);
                  channel.end();
                });
                child.on("close", (code) => {
                  channel.exit(code ?? 1);
                  channel.end(() => channel.close());
                });
              })().catch(() => {
                channel.exit(1);
                channel.end();
              });
            });
          }),
        );
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const backend = new SSHBackend({
        host: "127.0.0.1",
        port: address.port,
        username: user,
        password: "fixture-only",
      });
      t.after(async () => {
        backend.dispose();
        for (const client of clients) client.end();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const local = join(root, "upload");
      const bytes = Buffer.from([0, 255, 10, 13, 39, 36]);
      await writeFile(local, bytes);
      await backend.upload(local, "~/data ' 中文");
      assert.deepEqual(await readFile(join(home, "data ' 中文")), bytes);
      assert.equal(await backend.exists("~/data ' 中文"), true);
      assert.equal(await backend.exists("~/missing"), false);
      const literal = "$HOME $(printf should-stay-literal) 中文 ' quoted";
      const command = `value=$(printf %s ${quotePosixShellArg(literal)})\nprintf %s "$value" > "$HOME/result"`;
      await waitForClose(await backend.exec(command));
      assert.equal(await backend.readFile("~/result"), literal);
      await assert.rejects(
        waitForClose(await backend.exec("printf %s 'permission fixture' >&2; exit 23")),
        /exit code 23.*permission fixture/,
      );
      assert.ok(commands.every((source) => source.startsWith("/bin/sh -c ")));
      assert.ok(commands.every((source) => !source.includes(" -lc ")));
    },
  );
}
