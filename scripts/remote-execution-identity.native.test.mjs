import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { createRemoteBackend } from "../packages/server/src/remote/create-backend.ts";
import { quotePosixPathArg, quotePosixShellArg } from "../packages/server/src/remote/posixShell.ts";
import { remoteTargetSchema } from "../packages/shared/src/domains/runtime-environment/remoteTargetSchema.ts";

// 真实 OS 身份验收。配置保存在仓库外，不输出认证字段，也不创建账号/容器或自动提权。
const configFile = process.env.LCODE_REMOTE_IDENTITY_TARGETS_FILE;
const configured = configFile ? JSON.parse(await readFile(configFile, "utf8")) : {};

async function command(backend, source) {
  const stream = await backend.exec(source);
  let stdout = "",
    stderr = "";
  stream.stdout.on("data", (data) => {
    stdout += data.toString();
  });
  stream.stderr.on("data", (data) => {
    stderr += data.toString();
  });
  const closed = new Promise((resolve) => stream.onClose(resolve));
  const output = finished(stream.stdout, { cleanup: true });
  const errors = finished(stream.stderr, { cleanup: true });
  stream.stdin.end();
  const [code] = await Promise.all([closed, output, errors]);
  assert.equal(code, 0, stderr);
  return stdout;
}

for (const kind of ["ssh", "wsl", "docker"]) {
  test(
    `native ${kind}: real root and ordinary UID, ownership, quoting and denied access`,
    {
      skip: !configFile
        ? "set LCODE_REMOTE_IDENTITY_TARGETS_FILE to opt into native targets"
        : false,
      timeout: 90_000,
    },
    async (t) => {
      assert.ok(
        configured[kind]?.root && configured[kind]?.user,
        `${kind} requires root and user targets`,
      );
      const localRoot = await mkdtemp(join(tmpdir(), "lcode-native-identity-"));
      t.after(() => rm(localRoot, { recursive: true, force: true }));
      const bytes = Buffer.from([0, 255, 10, 13, 39, 36, 128]);
      const localFile = join(localRoot, "bytes");
      await writeFile(localFile, bytes);
      let rootOnlyFile;
      const cleanups = [];
      const backends = [];
      t.signal.addEventListener(
        "abort",
        () => {
          for (const backend of backends) backend.dispose();
        },
        { once: true },
      );
      try {
        for (const role of ["root", "user"]) {
          await t.test(role, async () => {
            const entry = configured[kind][role];
            const target = remoteTargetSchema.parse(entry.target);
            assert.equal(target.kind, kind);
            const backend = await createRemoteBackend(target);
            backends.push(backend);
            const uid = (await command(backend, "id -u")).trim();
            assert.match(uid, /^\d+$/u);
            if (role === "root") assert.equal(uid, "0");
            else assert.notEqual(uid, "0", "ordinary-user validation must not run as root");
            if (entry.expectedUid !== undefined) assert.equal(uid, String(entry.expectedUid));
            const home = (await command(backend, 'printf %s "$HOME"')).trim();
            assert.ok(home.startsWith("/") && !/[\r\n\0]/u.test(home));
            const directory = `${home}/.lcode/remote-identity-${randomUUID()}`;
            const file = `${directory}/中文 space ' $HOME $(printf literal)`;
            const result = `${directory}/result`;
            const blocked = `${directory}/blocked`;
            cleanups.push({ backend, directory, file, result, blocked });
            await command(
              backend,
              `mkdir -p ${quotePosixShellArg(directory)}; chmod 700 ${quotePosixShellArg(directory)}`,
            );
            await backend.upload(localFile, file);
            const hex = await command(
              backend,
              `od -An -v -tx1 ${quotePosixShellArg(file)} | tr -d ' \\n'`,
            );
            assert.equal(hex, bytes.toString("hex"));
            const owner = await command(
              backend,
              `stat -c %u ${quotePosixShellArg(file)} 2>/dev/null || stat -f %u ${quotePosixShellArg(file)}`,
            );
            assert.equal(owner.trim(), uid);
            const literal = "$HOME $(printf never) ' 中文";
            await command(
              backend,
              `v=$(printf %s ${quotePosixShellArg(literal)})\nprintf %s "$v" > ${quotePosixShellArg(result)}`,
            );
            assert.equal(await backend.readFile(result), literal);
            assert.equal(await backend.exists(result), true);
            assert.equal(await backend.exists(`${directory}/missing`), false);
            if (role === "root") {
              rootOnlyFile = result;
            } else {
              await assert.rejects(
                backend.readFile(entry.forbiddenPath ?? rootOnlyFile),
                /permission denied|eacces|operation not permitted/iu,
              );
              await command(
                backend,
                `mkdir ${quotePosixShellArg(blocked)}; chmod 500 ${quotePosixShellArg(blocked)}`,
              );
              await assert.rejects(backend.upload(localFile, `${blocked}/denied`));
              await command(backend, `chmod 700 ${quotePosixShellArg(blocked)}`);
            }
            // HOME 展开与实际上传目录一致；本机 integratedTerminalShell 不参与该命令。
            assert.equal(
              await backend.exists(`~/.lcode/${directory.split("/").at(-1)}/result`),
              true,
            );
          });
        }
      } finally {
        for (const owned of cleanups.reverse()) {
          await command(
            owned.backend,
            [
              `if [ -d ${quotePosixShellArg(owned.blocked)} ]; then chmod 700 ${quotePosixShellArg(owned.blocked)}; rm -f ${quotePosixShellArg(`${owned.blocked}/denied`)}; rmdir ${quotePosixShellArg(owned.blocked)}; fi`,
              `rm -f ${quotePosixPathArg(owned.file)} ${quotePosixPathArg(owned.result)}`,
              `rmdir ${quotePosixShellArg(owned.directory)}`,
            ].join("\n"),
          ).catch(() =>
            t.diagnostic(
              "native fixture cleanup failed; inspect the reserved remote-identity directory",
            ),
          );
        }
        for (const backend of backends) {
          if (backend.disposeAndWait) await backend.disposeAndWait();
          else backend.dispose();
        }
      }
    },
  );
}
