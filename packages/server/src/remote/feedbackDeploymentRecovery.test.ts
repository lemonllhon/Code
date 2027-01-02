import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { Emitter } from "@lcode/rpc";
import type { IRemoteBackend, RemoteDisconnectEvent } from "./backend.js";
import { createCloseEventController } from "./closeEvent.js";
import { connectRemote } from "./connect.js";
import { readRemoteAssetComponentMeta } from "./remoteAssetLiveIdentity.js";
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

test("connectRemote abort flushes deploy-lock release marker before disposing backend", async () => {
  const events: string[] = [];
  const abortController = new AbortController();
  let deployTaskEntered!: () => void;
  const deployStarted = new Promise<void>((resolve) => {
    deployTaskEntered = resolve;
  });
  let releaseStream!: PassThrough;
  const lockClose = createCloseEventController();
  const backend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exists: async () => {
      events.push("deploy-task-entered");
      deployTaskEntered();
      await new Promise(() => {});
      return false;
    },
    readFile: async () => "",
    upload: async () => {},
    dispose: () => {
      assert.equal(releaseStream.writableEnded, true);
      events.push("backend-disposed");
      lockClose.fire(-1);
    },
    exec: async (command) => {
      const holder = /\.deploy\.lock\.holder-([a-f0-9-]+)\.sh/u.exec(command);
      assert.ok(holder, "expected deploy lock exec");
      const token = holder[1]!;
      const stdin = new PassThrough();
      releaseStream = stdin;
      stdin.on("data", (chunk: Buffer | string) => {
        if (chunk.toString().includes(`lcode-deploy-lock-release:${token}`)) {
          events.push("lock-release-written");
        }
      });
      const origEnd = stdin.end.bind(stdin);
      stdin.end = ((...args: Parameters<typeof stdin.end>) => {
        events.push("lock-stdin-ended");
        return origEnd(...args);
      }) as typeof stdin.end;
      const stdout = new PassThrough();
      setImmediate(() => {
        events.push("lock-acquired");
        stdout.write(`lcode-deploy-lock-acquired:${token}\n`);
      });
      return {
        stdin,
        stdout,
        stderr: new PassThrough(),
        onClose: lockClose.event,
      };
    },
  };

  const cancelError = Object.assign(new Error("远程连接已取消"), { name: "AbortError" });
  const connecting = connectRemote(backend, {
    signal: abortController.signal,
    remoteAssetNetwork: {
      fetch: async () => {
        throw new Error("unexpected network");
      },
    },
  });
  await deployStarted;
  abortController.abort(cancelError);
  await assert.rejects(connecting, (error) => error === cancelError);
  assert.deepEqual(events, [
    "lock-acquired",
    "deploy-task-entered",
    "lock-release-written",
    "lock-stdin-ended",
    "backend-disposed",
  ]);
});

test("readRemoteAssetComponentMeta propagates transport and cancel failures instead of reporting missing meta", async () => {
  const disconnectedError = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  const deadBackend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exists: async () => {
      throw disconnectedError;
    },
    readFile: async () => {
      throw new Error("Command failed (code -1): ");
    },
    upload: async () => {},
    exec: async () => {
      throw disconnectedError;
    },
    dispose() {},
  };
  await assert.rejects(
    readRemoteAssetComponentMeta(deadBackend, "node-runtime"),
    (error) => error === disconnectedError,
  );

  const aborted = new AbortController();
  const abortReadError = new Error("Command failed (code -1): ");
  aborted.abort(new Error("远程连接已取消"));
  let existsCalled = 0;
  const abortedBackend: IRemoteBackend = {
    ...deadBackend,
    exists: async () => {
      existsCalled++;
      return false;
    },
    readFile: async () => {
      throw abortReadError;
    },
  };
  await assert.rejects(
    readRemoteAssetComponentMeta(abortedBackend, "node-runtime", aborted.signal),
    (error) => error === abortReadError,
  );
  assert.equal(existsCalled, 0);

  const missingBackend: IRemoteBackend = {
    ...deadBackend,
    exists: async () => false,
    readFile: async () => {
      throw new Error("Command failed (code 1): cat: No such file or directory");
    },
  };
  assert.equal(await readRemoteAssetComponentMeta(missingBackend, "node-runtime"), null);

  const corruptBackend: IRemoteBackend = {
    ...deadBackend,
    exists: async () => true,
    readFile: async () => "{broken-json",
  };
  assert.equal(await readRemoteAssetComponentMeta(corruptBackend, "node-runtime"), null);
});
