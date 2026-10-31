import assert from "node:assert/strict";
import test from "node:test";
import { RewindStrategy } from "@lcode/contracts";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { V4CommandExecutor } from "../executor.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

function fixture(
  type: "editUserQuery" | "retryTurn",
  finalizing = false,
  validTarget = true,
  stopFailure = false,
) {
  const stopped = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  const order: string[] = [];
  let foregroundId: string | undefined = finalizing ? undefined : "old-execution";
  let idle = false;
  let history = ["old-user", "old-Bash-call"];
  const record = {
    persistence: "immediate",
    traceContext: {},
    app: {
      sessionId: "session",
      readTarget: async () => null,
      runtime: {
        stopActiveForegroundExecution: () => {
          order.push("stop");
          if (stopFailure) throw new Error("foreground stop failed");
          stopped.resolve();
          void cleanup.promise.then(() => {
            history.push("old-Bash-cancelled-result");
            order.push("Bash settled");
            foregroundId = undefined;
            idle = true;
          });
          return finalizing
            ? { kind: "idle" }
            : { kind: "stopped", foregroundExecutionId: foregroundId };
        },
        getActiveForegroundExecutionId: () => foregroundId,
        isForegroundExecutionIdleForPromotion: () => idle,
        rewindConversationToMessage: async () => {
          assert.equal(idle, true, "rewind must wait for the cancelled Bash result");
          assert.deepEqual(history, ["old-user", "old-Bash-call", "old-Bash-cancelled-result"]);
          history = [];
          order.push("rewind");
          return { strategy: RewindStrategy.ActiveChain };
        },
      },
      sendInput: async () => {
        order.push("new prompt");
        assert.deepEqual(history, [], "new request must not contain old branch tool results");
        return { kind: "started_turn", completion: Promise.resolve({ events: [] }) };
      },
    },
  } as unknown as V4SessionRecordView;
  const host = {
    getRecord: () => record,
    resolveRowActionTarget: () => ({
      ok: validTarget,
      messageId: "old-user",
      editTarget: {
        transcriptMessageId: "old-user",
        intent: { kind: "sendText", text: "original", sourceCommandId: "original-command" },
      },
    }),
  } as unknown as V4CommandCoreHost;
  const envelope = {
    type,
    commandId: "edited-command",
    clientId: "client",
    sessionId: "session",
    issuedAt: 1,
    payload: { target: { rowId: 1, entityId: "old-user" }, newText: "edited" },
  } as CommandEnvelope;
  return {
    run: () => new V4CommandExecutor(host).execute(envelope),
    stopped: stopped.promise,
    release: () => cleanup.resolve(),
    order,
  };
}

for (const type of ["editUserQuery", "retryTurn"] as const) {
  for (const finalizing of [false, true]) {
    test(
      `${type} waits for Core-only ${finalizing ? "finalization" : "running Bash"} before rewind`,
      { timeout: 2000 },
      async () => {
        const f = fixture(type, finalizing);
        const running = f.run();
        // 同时观察失败，旧实现直接 rewind 时立即失败，不依赖等待超时证明回归。
        await Promise.race([f.stopped, running]);
        assert.deepEqual(f.order, ["stop"]);
        f.release();
        await running;
        assert.deepEqual(f.order, ["stop", "Bash settled", "rewind", "new prompt"]);
      },
    );
  }

  test(`${type} rejects invalid targets before stopping the running turn`, async () => {
    const f = fixture(type, false, false);
    await assert.rejects(f.run(), /最后一轮/);
    assert.deepEqual(f.order, []);
  });

  test(`${type} does not rewind or start a prompt when preemption fails`, async () => {
    const f = fixture(type, false, true, true);
    await assert.rejects(f.run(), /foreground stop failed/);
    assert.deepEqual(f.order, ["stop"]);
  });
}
