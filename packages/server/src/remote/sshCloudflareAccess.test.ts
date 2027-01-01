import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRemoteBackend } from "./create-backend.js";
import { SSHBackend } from "./ssh-backend.js";

const target = {
  kind: "ssh",
  host: "127.0.0.1",
  port: 1,
  username: "fixture",
  cloudflareAccess: true,
} as const;

test("Cloudflare Access cannot fall back to direct SSH or mix with a settings proxy", async () => {
  await assert.rejects(createRemoteBackend(target), /Cloudflare Access/);
  assert.throws(() => new SSHBackend(target), /Cloudflare Access/);
  for (const conflict of [{ useProxy: true }, { proxyProfileId: "profile" }]) {
    await assert.rejects(
      createRemoteBackend(
        { ...target, ...conflict },
        { sshProxy: () => assert.fail("conflicting routes must not open a socket") },
      ),
      /Cloudflare Access/,
    );
  }
});

test("an initial tunnel error immediately disposes the duplex and logs only its route", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (line: string) => logs.push(line));
  t.mock.method(console, "error", (line: string) => logs.push(line));
  const socket = new PassThrough();
  const backend = await createRemoteBackend(target, {
    sshProxy: async (destination) => {
      assert.deepEqual(destination, { host: target.host, port: target.port });
      setImmediate(() => socket.emit("error", new Error("fixture tunnel closed")));
      return socket;
    },
  });
  try {
    await assert.rejects(backend.detect(), /fixture tunnel closed/);
    assert.equal(socket.destroyed, true);
    assert.match(logs.join("\n"), /route=cloudflare-access/);
    assert.doesNotMatch(logs.join("\n"), /route=direct|127\.0\.0\.1|fixture/);
  } finally {
    backend.dispose();
  }
});
