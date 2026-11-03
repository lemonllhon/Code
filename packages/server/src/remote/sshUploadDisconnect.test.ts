import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import { SSHBackend } from "./ssh-backend.js";

test(
  "SSH socket reset during SFTP rejects the upload and a fresh connection can upload",
  { timeout: 10_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "lcode-ssh-reset-"));
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    let socket: Socket | undefined;
    let reset = true;
    let uploaded = 0;
    let execUploads = 0;
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
      client.on("error", () => {});
      client.on("authentication", (context) => context.accept());
      client.on("ready", () =>
        client.on("session", (accept) => {
          const session = accept();
          session.on("exec", (acceptExec, _reject, info) => {
            const channel = acceptExec();
            if (info.command.includes("cat >")) execUploads++;
            if (info.command.includes("printf")) channel.write("/fixture-home");
            channel.exit(0);
            channel.end();
          });
          session.on("sftp", (acceptSftp) => {
            const sftp = acceptSftp();
            sftp.on("OPEN", (id) => sftp.handle(id, Buffer.from([1])));
            sftp.on("WRITE", (id, _handle, _offset, data) => {
              if (reset) {
                reset = false;
                socket!.destroy(
                  Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
                );
                return;
              }
              uploaded += data.length;
              sftp.status(id, ssh2.utils.sftp.STATUS_CODE.OK);
            });
            sftp.on("CLOSE", (id) => sftp.status(id, ssh2.utils.sftp.STATUS_CODE.OK));
          });
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const makeBackend = () =>
      new SSHBackend({
        host: "127.0.0.1",
        port: address.port,
        username: "fixture",
        password: "fixture",
        openSocket: async () => {
          socket = createConnection(address.port, "127.0.0.1");
          await once(socket, "connect");
          return socket;
        },
      });
    const backend = makeBackend();
    const retry = makeBackend();
    try {
      const local = join(root, "node-fixture");
      const payload = Buffer.alloc(512 * 1024, 42);
      await writeFile(local, payload);
      const progress: number[] = [];
      await assert.rejects(
        backend.upload(local, "~/node.new", {
          onProgress: ({ uploadedBytes }) => progress.push(uploadedBytes),
        }),
        { code: "ECONNRESET" },
      );
      const atFailure = progress.length;
      await assert.rejects(backend.exec("true"), { code: "ECONNRESET" });
      await retry.upload(local, "~/node.new-retry");
      assert.equal(uploaded, payload.length);
      assert.equal(execUploads, 0);
      assert.equal(progress.length, atFailure);
    } finally {
      backend.dispose();
      retry.dispose();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
