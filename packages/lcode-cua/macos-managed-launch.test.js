import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { once } from "node:events";
import test from "node:test";
import { launchManagedMacHelper } from "./macos-managed-launch.js";
import { createHelperBootstrapRequest } from "./broker.js";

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
