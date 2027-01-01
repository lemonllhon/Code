import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteSessionStore } from "@lcode/adapters";
import { createProjectId, createSessionId } from "@lcode/contracts";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import type { AgentRuntime } from "../../core/src/runtime/agent-runtime.js";
import { ProductProjection } from "../src/lcode-protocol-v4/product-projection.js";
import { synthesizeEventsFromMessages } from "../src/lcode-protocol-v4/transcript-hydration.js";

const blocked =
  '<｜DSML｜ calls><｜DSML｜ invoke name="Fixture">privateScript()</｜DSML｜ invoke></｜DSML｜ calls>';
const safe = "面板有三项。";
function replies(projection: ProductProjection) {
  return projection
    .getSnapshot()
    .rows.window.flatMap((row) => (row.kind === "assistantText" ? [row.text] : []));
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  for (const modelStreaming of ["on", "off"] as const)
    for (const variant of ["fallback", "mixed", "success"] as const) {
      test(`raw tool markup: ${deliveryKind}/${modelStreaming}/${variant} live and SQLite reopen agree`, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "lcode-projection-fixture-"));
        const dbPath = join(root, "session.db");
        const sessionId = createSessionId();
        let store = createSqliteSessionStore({ dbPath });
        t.after(async () => {
          store.close();
          await rm(root, { recursive: true, force: true });
        });
        await store.createSession({
          id: sessionId,
          projectID: createProjectId(),
          slug: "fixture",
          title: "Test",
          directory: root,
          version: "test",
        });
        const { runtime, model } = createMockRuntime(
          {
            deliveryKind,
            clientMode: deliveryKind,
            modelStreaming,
            workingDirectory: root,
            toolAllowlist: ["Read"],
          },
          undefined,
          sessionId,
          { sessionStore: store },
        );
        t.after(() =>
          (
            runtime as typeof runtime & Pick<AgentRuntime, "closeBrowserSession">
          ).closeBrowserSession(),
        );
        const live = new ProductProjection(sessionId, "live");
        runtime.eventSinks.add({
          onSessionEvent(event) {
            live.applyEvent(event);
          },
        });
        let count = 0;
        function response() {
          assert.ok(++count <= 2);
          if (count === 1) return variant === "fallback" ? blocked : "临时片段。" + blocked;
          if (variant === "fallback") return blocked;
          return variant === "mixed" ? safe + "\n" + blocked : safe;
        }
        model.generateText = async () => ({
          text: response(),
          finishReason: "stop",
          usage: { outputTokens: 5 },
        });
        model.streamText = async function* () {
          yield { type: "text_start", id: "sample" };
          for (const text of response()) yield { type: "text_delta", id: "sample", text };
          yield { type: "text_end", id: "sample" };
          yield { type: "finish", finishReason: "stop", usage: { outputTokens: 5 } };
        };
        const result = await runtime.executeTurn("说明示例面板。", undefined, {
          toolDisallowlist: ["*"],
          abortSignal: t.signal,
        });
        assert.equal(count, 2);
        if (variant === "fallback") assert.match(result.response, /已被拦截/);
        else assert.equal(result.response, safe);
        store.close();
        store = createSqliteSessionStore({ dbPath });
        const messages = await store.messages({ sessionID: sessionId });
        assert.doesNotMatch(
          JSON.stringify(messages),
          /privateScript|DSML|临时片段|raw tool-call markup/,
        );
        const cold = new ProductProjection(sessionId, "cold");
        for (const event of synthesizeEventsFromMessages(messages, { sessionId }))
          cold.applyEvent(event);
        assert.deepEqual(replies(cold), [result.response]);
        assert.deepEqual(replies(live), replies(cold));
      });
    }
