import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createNodeExecutionAdapter,
  createNodeFileSystemAdapter,
  createSqliteSessionStore,
} from "@lcode/adapters";
import {
  createInMemorySessionEventStore,
  createRootTraceContext,
  goalAcceptanceSchema,
  type Model,
  type SessionId,
} from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";

const supplied = process.argv.find((arg) => arg.startsWith("--events="))?.slice("--events=".length);
const witness = supplied?.split(",") ?? [
  "goalVerifyStart",
  "pauseGoal",
  "resumeGoal",
  "goalVerifyPass",
];
assert.deepEqual(witness, ["goalVerifyStart", "pauseGoal", "resumeGoal", "goalVerifyPass"]);

for (const events of [
  ["goalVerifyStart", "goalVerifyPass"],
  ["goalVerifyStart", "pauseGoal", "goalVerifyPass"],
  witness,
]) {
  test("strict Goal revision replay " + events.join(" → "), async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "strict-goal-replay-"));
    const dbPath = join(root, "session.db");
    const store = createSqliteSessionStore({ dbPath });
    const writer = createSqliteSessionStore({ dbPath });
    const executionPort = createNodeExecutionAdapter({ outputRootDir: join(root, "output") });
    const sessionID = "strict-goal-replay" as SessionId;
    let verifications = 0;
    const model = {
      providerId: "fixture",
      modelId: "fixture",
      optionSpecs: { maxOutputTokens: { max: 512 } },
      properties: { inputFormat: { supportsText: true }, supportsMidConversationSystem: true },
      options: {},
      bind: () => model,
      generateText: async () => {
        verifications++;
        return {
          text: JSON.stringify({ passed: true, reason: "Observed check passed.", nextAction: "" }),
          finishReason: "stop",
        };
      },
    } as unknown as Model;
    const runtime = new AgentRuntime(
      sessionID,
      {
        workingDirectory: root,
        workspacePath: root,
        mode: "yolo",
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        memory: { enabled: false },
        subagents: { enabled: false },
      },
      {
        sessionStore: store,
        eventStore: createInMemorySessionEventStore(),
        modelFactory: () => model,
        fileSystemPort: createNodeFileSystemAdapter(),
        executionPort,
      },
    );
    try {
      const command = "node check.mjs";
      await writeFile(
        join(root, "check.mjs"),
        "import {writeFile} from 'node:fs/promises'; await writeFile('receipt.txt','ok',{flag:'wx'});",
      );
      await runtime.ensureSessionPersistedForExternalActivity("work");
      const target = await store.setTarget({
        sessionID,
        objective: "Verify the fixture",
        acceptance: goalAcceptanceSchema.parse({
          policy: "strict",
          requirements: [
            {
              id: "test",
              description: "Produce one receipt",
              source: "Bash",
              command,
              inputPaths: ["check.mjs"],
              artifactPaths: ["receipt.txt"],
            },
          ],
        }),
      });
      await runtime.recordTargetChanged({
        action: "set",
        source: "command",
        target,
        traceContext: createRootTraceContext(),
      });
      const result = await runtime.getToolExecutor().execute({
        id: "live-check",
        name: "Bash",
        input: { command },
      } as never);
      assert.equal(result.success, true, JSON.stringify(result.error));
      const interleaving = events.slice(1, -1);
      const original = store.updateTargetStatus.bind(store);
      let commits = 0;
      // 在真实 Runtime 形成条件提交之后让第二个连接写入，确定性重放同一目标恢复为 active 的窗口。
      store.updateTargetStatus = async (input) => {
        if (input.status !== "complete") return original(input);
        commits++;
        assert.equal(input.expected?.targetID, target.targetID);
        assert.equal(input.expected?.stateRevision, 0);
        assert.equal(input.expected?.evidenceHeads?.length, 1);
        for (const [index, action] of interleaving.entries()) {
          const status = action === "pauseGoal" ? "paused" : "active";
          const next = await writer.updateTargetStatus({ sessionID, status });
          assert.equal(next?.targetID, target.targetID);
          assert.equal(next?.stateRevision, index + 1);
          assert.equal(next?.status, status);
        }
        const committed = await original(input);
        assert.equal(committed?.status ?? null, interleaving.length ? null : "complete");
        return committed;
      };
      await runtime.continueActiveTargetIfIdle({ verifyBeforeContinue: true });
      assert.equal(verifications, 1);
      assert.equal(commits, 1);
      const expected = !interleaving.length
        ? "complete"
        : interleaving.at(-1) === "pauseGoal"
          ? "paused"
          : "active";
      const projection = await runtime.getProjection();
      const decision = projection.targetCompletionVerificationTimeline.at(-1);
      assert.equal(decision?.verification?.passed, !interleaving.length);
      if (interleaving.length) assert.equal(decision?.status, "failed_closed");
      const cold = createSqliteSessionStore({ dbPath });
      try {
        const persisted = await cold.readTarget({ sessionID });
        assert.equal(persisted?.status, expected);
        assert.equal(persisted?.stateRevision, interleaving.length || 1);
        assert.equal(
          (await cold.sessionEntries({ sessionID, type: "goal/evidence/v1" })).length,
          1,
        );
      } finally {
        cold.close();
      }
    } finally {
      runtime.beginShutdown();
      await executionPort.close?.();
      writer.close();
      store.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
