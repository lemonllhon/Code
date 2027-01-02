import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { Emitter } from "@lcode/rpc";
import type { IRemoteBackend, RemoteDisconnectEvent } from "./backend.js";
import { createCloseEventController } from "./closeEvent.js";
import { withRemoteDeployLock } from "./remoteDeployLock.js";

for (const acquired of [false, true]) {
  test(
    "deployment reports socket reset " +
      (acquired ? "during upload" : "while waiting for the lock"),
    async () => {
      const disconnect = new Emitter<RemoteDisconnectEvent>();
      const close = createCloseEventController();
      const stdout = new PassThrough();
      const reset = Object.assign(new Error("fixture socket reset"), { code: "ECONNRESET" });
      let tasks = 0;
      let commands = 0;
      const backend: IRemoteBackend = {
        onDidDisconnect: disconnect.event,
        detect: async () => ({ platform: "linux", arch: "x64" }),
        exists: async () => false,
        readFile: async () => "",
        upload: async () => {
          throw reset;
        },
        dispose: () => assert.fail("waiter disposed shared backend"),
        exec: async () => {
          commands++;
          setImmediate(() => {
            if (acquired) stdout.write("lcode-deploy-lock-acquired:fixture\n");
            else disconnect.fire({ reason: "error", error: reset });
          });
          return {
            stdin: new PassThrough(),
            stdout,
            stderr: new PassThrough(),
            onClose: close.event,
          };
        },
      };
      try {
        await assert.rejects(
          withRemoteDeployLock(
            backend,
            { ownerToken: "fixture", acquireTimeoutMs: 1500 },
            async () => {
              tasks++;
              close.fire(-1);
              await backend.upload("fixture.cjs", "fixture.new");
            },
          ),
          (error) =>
            acquired
              ? error instanceof AggregateError &&
                error.cause === reset &&
                error.errors.length === 2 &&
                /ECONNRESET/.test(error.message)
              : error === reset,
        );
        assert.equal(commands, 1);
        assert.equal(tasks, acquired ? 1 : 0);
      } finally {
        disconnect.dispose();
      }
    },
  );
}
