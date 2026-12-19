import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CoreErrorType,
  createRootTraceContext,
  SessionEventType,
  type SessionEvent,
  type SessionId,
  type TraceContext,
  type SubagentRunRequest,
} from "@lcode/contracts";
import { resolvePlannedSelection } from "../runtime/helpers/subagent-selection.js";
import type { AgentRuntimeInternal } from "../runtime/internal.js";
import { controlOrchestratedSubagent } from "../runtime/methods/subagent-control.js";
import { InMemoryRuntimeTaskRegistry } from "../runtime-task/registry.js";
import type { AgentProfile } from "./profile.js";
import { createExploreSubagentPort } from "./runner.js";
import { agentToolEntry } from "../tool/handlers/agent.js";
import { hasStreamRecoveryBudget } from "../runtime/methods/streaming-recovery.js";
import type { RegularTurnLoopState } from "../runtime/methods/turn-loop-state.js";

const parent = { providerId: "one", modelId: "primary" };
const selection = { providerId: "two", modelId: "target", options: { speed: "fast" } };
const fallback = { providerId: "three", modelId: "alternate" };
const role = "backend";
const profile = { name: role, modelSelection: parent } as AgentProfile;
const orchestration = { id: "api", selection, role };

test("an assignment pins its authorized selection, including speed, without changing its role", () => {
  const input = { profile, orchestration, parentSelection: parent };
  assert.deepEqual(resolvePlannedSelection(input).selection, selection);
  assert.deepEqual(resolvePlannedSelection({ ...input, resumed: fallback }).selection, fallback);
  assert.throws(
    () =>
      resolvePlannedSelection({
        ...input,
        orchestration: { ...orchestration, role: "reviewer" },
      }),
    /role/i,
  );
  assert.throws(() => resolvePlannedSelection({ ...input, overrideSelection: parent }));
  assert.throws(() =>
    resolvePlannedSelection({ ...input, resolveSelection: () => ({ effectiveSelection: parent }) }),
  );
  assert.deepEqual(
    resolvePlannedSelection({
      ...input,
      orchestration: { id: "api", role },
    }).selection,
    parent,
  );
});

test("only a user-approved fallback can replace a pinned unavailable model", () => {
  const input = {
    profile,
    orchestration,
    resolveSelection: (model: typeof parent) => ({
      effectiveSelection: model.providerId === selection.providerId ? null : model,
    }),
  };
  assert.throws(() => resolvePlannedSelection(input));
  assert.deepEqual(
    resolvePlannedSelection({
      ...input,
      orchestration: { ...orchestration, fallback },
    }).selection,
    fallback,
  );
  assert.throws(() =>
    resolvePlannedSelection({
      ...input,
      resumed: selection,
      orchestration: { ...orchestration, fallback },
    }),
  );
});

const childSessionId = "child" as SessionId;
const sessionId = "parent" as SessionId;
const agentId = "run-id";
const command = {
  agentId,
  childSessionId,
  expectedAttempt: "attempt-1",
  commandId: "switch-1",
  action: "switch" as const,
  selection: fallback,
};

function fixture() {
  const registry = new InMemoryRuntimeTaskRegistry();
  let switches = 0;
  registry.register({
    type: "local_agent",
    taskId: agentId,
    agentId,
    agentType: role,
    childSessionId,
    startedAt: new Date(),
    lifecycleId: command.expectedAttempt,
    status: "running",
    parentSessionId: sessionId,
    description: "implementation",
    orchestration,
    traceContext: {} as TraceContext,
    modelSelection: selection,
    switchOrchestrationModel: async () => {
      switches++;
      return "applied";
    },
  });
  const runtime = {
    runtimeTaskRegistry: registry,
    sessionId,
    branchGeneration: 0,
    config: { subagents: { profiles: [profile] } },
  } as unknown as AgentRuntimeInternal;
  return { registry, runtime, switches: () => switches };
}

test("single-task switch rejects stale attempts, child IDs, unsafe handoffs and duplicated dispatch", async () => {
  const { registry, runtime, switches } = fixture();
  const run = (input: typeof command) => controlOrchestratedSubagent.call(runtime, input);
  await assert.rejects(run({ ...command, expectedAttempt: "other" }));
  await assert.rejects(run({ ...command, childSessionId: "other" as SessionId }));
  assert.equal(switches(), 0);
  await Promise.all([run(command), run(command)]);
  assert.equal(switches(), 1);
  registry.update(agentId, (task) => ({ ...task, orchestrationUnsafe: true }));
  await assert.rejects(run({ ...command, commandId: "switch-2" }));
  registry.update(agentId, (task) => ({
    ...task,
    orchestrationUnsafe: false,
    branchGeneration: 2,
  }));
  await assert.rejects(run({ ...command, commandId: "switch-3" }));
  assert.equal(switches(), 1);
});

test("Agent accepts only the user assignment from the claim and awaits a concrete result", async () => {
  const calls: SubagentRunRequest[] = [];
  const context = {
    toolCallId: "tool-1",
    subagentPort: {
      launch: async (request: SubagentRunRequest) => {
        calls.push(request);
      },
    },
    orchestration: {
      claim: (kind: string, id: string, callId: string) => {
        assert.deepEqual([kind, id, callId], ["agent", "api", "tool-1"]);
        return { kind, ...orchestration, task: "Implement the feature." };
      },
    },
  };
  const input = {
    description: "scope",
    prompt: "Verify it",
    orchestrationTaskId: "api",
    selection: parent,
  };
  await assert.rejects(agentToolEntry.handler(input, {} as never));
  await assert.rejects(
    agentToolEntry.handler({ ...input, run_in_background: true }, context as never),
  );
  await assert.rejects(
    agentToolEntry.handler({ ...input, subagent_type: "reviewer" }, context as never),
  );
  await agentToolEntry.handler(input, context as never);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.orchestration?.selection, selection);
  assert.equal(calls[0]?.agentType, role);
  assert.match(calls[0]?.prompt ?? "", /^Implement the feature\./);
});

test("an explicit retry limit also bounds partial stream recovery", () => {
  const state = { streamRecoveryRetryCount: 1 } as RegularTurnLoopState;
  assert.equal(hasStreamRecoveryBudget(state, 1), false);
  assert.equal(hasStreamRecoveryBudget(state, 2), true);
  assert.equal(hasStreamRecoveryBudget(state), true);
});

test("only the user can resume a failed assignment with a new model and the prior write scope", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "orchestration-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const registry = new InMemoryRuntimeTaskRegistry();
  const requested = { ...orchestration, role: "general-purpose" };
  const trace = createRootTraceContext({ sessionId });
  const writePath = join(root, "work.txt");
  const launches: string[] = [];
  const taskPort = createExploreSubagentPort({
    createAgentId: () => agentId,
    runtimeTaskRegistry: registry,
    outputRootDir: root,
    emitParentEvent: async () => {},
    enqueueParentTaskNotification: () => undefined,
    runExploreAgent: async (request) => {
      await request.onSessionReady?.();
      assert.deepEqual(request.orchestration, requested);
      assert.deepEqual(request.writablePaths, [writePath]);
      launches.push(String(request.sessionId));
      if (!request.resumeFromStore) {
        registry.update(agentId, (task) => ({ ...task, modelSelection: selection }));
        throw new Error("model failed");
      }
      assert.deepEqual(registry.get(agentId)?.modelSelection, fallback);
      assert.match(request.prompt, /Inspect current changes/);
      assert.match(request.prompt, /addition/);
      return { events: [], response: "ok", traceId: trace.traceId };
    },
  });
  const input = {
    sessionId,
    agentType: requested.role,
    description: "implementation",
    prompt: "do work",
    parentToolCallId: "dispatch",
    workspaceRoot: root,
    workingDirectory: root,
    trace,
    orchestration: requested,
    writablePaths: [writePath],
  };
  await assert.rejects(taskPort.launch({ ...input, runInBackground: true }));
  await assert.rejects(
    taskPort.launch(input),
    (error: Error) => error.cause instanceof Error && error.cause.message === "model failed",
  );
  const failed = registry.get(agentId)!;
  assert.equal(failed.status, "failed");
  assert.equal(
    (await taskPort.sendMessage!({ ...input, to: agentId, summary: "resume", message: "retry" }))
      .status,
    "failed",
  );
  const owner = {
    runtimeTaskRegistry: registry,
    sessionId,
    workingDirectory: root,
    workspaceRoot: root,
    subagentPort: taskPort,
    config: {},
    branchGeneration: 0,
  } as unknown as AgentRuntimeInternal;
  const retry = {
    ...command,
    action: "retry" as const,
    expectedAttempt: failed.lifecycleId!,
    childSessionId: failed.childSessionId!,
    message: "addition",
  };
  const receipt = await controlOrchestratedSubagent.call(owner, retry);
  assert.notEqual(receipt.attempt, failed.lifecycleId);
  assert.equal(receipt.status, "resumed");
  await assert.rejects(controlOrchestratedSubagent.call(owner, retry));
  const terminal = await registry.waitForTerminal(agentId);
  assert.equal(terminal?.status, "completed");
  assert.deepEqual(launches, [failed.childSessionId, failed.childSessionId]);
});

for (const phase of ["running", "saving"] as const) {
  test(`stopping a foreground assignment while ${phase} cancels its tool without a background turn`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "orchestration-stop-"));
    const registry = new InMemoryRuntimeTaskRegistry();
    const events: SessionEvent[] = [];
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const trace = createRootTraceContext({ sessionId });
    let signal: AbortSignal | undefined;
    let notifications = 0;
    const port = createExploreSubagentPort({
      createAgentId: () => agentId,
      outputRootDir: root,
      runtimeTaskRegistry: registry,
      emitParentEvent: async (event) => {
        events.push(event);
      },
      enqueueParentTaskNotification: () => {
        notifications++;
      },
      runExploreAgent: async (request, options) => {
        signal = options?.signal;
        await request.onSessionReady?.();
        ready.resolve();
        await release.promise;
        return { response: "late success", events: [], traceId: trace.traceId };
      },
    });
    const running = port.launch({
      sessionId,
      agentType: "general-purpose",
      description: "implementation",
      prompt: "do work",
      parentToolCallId: "dispatch",
      workspaceRoot: root,
      workingDirectory: root,
      trace,
      orchestration: { id: "api", selection },
    });
    const outcome = running.then(
      () => "completed",
      (error: { type: CoreErrorType }) => error.type,
    );
    t.after(async () => {
      release.resolve();
      await outcome;
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    await Promise.race([
      ready.promise,
      outcome.then(() => assert.fail("Agent never became ready")),
    ]);
    const attempt = registry.get(agentId)!.lifecycleId;
    if (phase === "saving") {
      // 让子模型的 Promise 链跑完，进入多步异步产物写入，尚未提交成功终态。
      release.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(registry.get(agentId)?.status, "running");
    const stop = () => port.stopTask!(agentId, { expectedAttempt: attempt });
    const [stopped, duplicate] = await Promise.all([stop(), stop()]);
    release.resolve();
    assert.equal(await outcome, CoreErrorType.ToolCancelled);
    assert.equal(stopped?.status, "killed");
    assert.equal(duplicate?.status, "killed");
    assert.equal(signal?.aborted, true);
    assert.equal(notifications, 0);
    assert.equal(
      events.some((event) => event.type === SessionEventType.BackgroundTaskCompleted),
      false,
    );
    const stops = events.filter((event) => event.type === SessionEventType.SubagentStopped);
    assert.equal(stops.length, 1);
    assert.partialDeepStrictEqual(stops[0]?.payload, { status: "stopped", background: false });
    const metadata = join(dirname(stopped!.outputFile!), "metadata.json");
    assert.equal(JSON.parse(await readFile(metadata, "utf8")).status, "stopped");
  });
}
