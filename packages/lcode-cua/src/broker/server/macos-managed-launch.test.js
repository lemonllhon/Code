import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { launchManagedMacHelper } from "./macos-managed-launch.js";
import { createHelperBootstrapRequest } from "../broker.js";

test("Launch Services PID and kernel peer must agree before a credential is sent", async () => {
  // 命名管道与 Unix 套接字共用流测试；Darwin 内核查询作为边界注入。
  for (const peerPid of [42, 17]) {
    let reply = "";
    let closed;
    let stopped = false;
    const start = launchManagedMacHelper({
      identity: { appPath: "/fixture.app", bundleId: "fixture", executablePath: "/fixture" },
      args: [],
      credential: { capability: "fixture-credential", generation: 0 },
      timeoutMs: 1500,
      peerPid: async () => peerPid,
      launch: async (_identity, args) => {
        const stream = createConnection(args.at(-1));
        stream.on("error", () => {});
        closed = once(stream, "close").catch(() => {});
        stream.on("data", (chunk) => {
          reply += chunk;
        });
        // 请求中的 PID 可以伪造，拒绝分支只相信内核。
        stream.write(
          JSON.stringify(createHelperBootstrapRequest({ pid: 42, nonce: "fixture" })) + "\n",
        );
        return {
          pid: 42,
          terminate: async () => {
            stopped = true;
          },
        };
      },
    });
    if (peerPid === 42) assert.equal((await start).pid, 42);
    else await assert.rejects(start);
    await closed;
    assert.equal(reply.includes("fixture-credential"), peerPid === 42);
    assert.equal(stopped, peerPid !== 42);
  }
});

test("empty bootstrap disconnect surfaces the Helper startup_failed reason from exit log", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-cua-launch-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exitLogPath = join(dir, "helper.exit.log");
  await writeFile(
    exitLogPath,
    `${JSON.stringify({ timestamp: "2020-01-01T00:00:00.000Z", event: "startup_failed", error: "Stale earlier failure" })}\n`,
    "utf8",
  );
  await assert.rejects(
    launchManagedMacHelper({
      identity: { appPath: "/fixture.app", bundleId: "fixture", executablePath: "/fixture" },
      args: ["--exit-log", exitLogPath],
      credential: { capability: "fixture-credential", generation: 0 },
      timeoutMs: 1500,
      peerPid: async () => 42,
      launch: async (_identity, args) => {
        const stream = createConnection(args.at(-1));
        stream.on("error", () => {});
        await once(stream, "connect");
        await writeFile(
          exitLogPath,
          `${JSON.stringify({ timestamp: new Date().toISOString(), event: "startup_failed", error: "Expected the LCode desktop Node service." })}\n`,
          { flag: "a", encoding: "utf8" },
        );
        stream.destroy();
        return { pid: 42, terminate: async () => {} };
      },
    }),
    /Incomplete Helper bootstrap frame\. \(Expected the LCode desktop Node service\.\)/u,
  );
});
