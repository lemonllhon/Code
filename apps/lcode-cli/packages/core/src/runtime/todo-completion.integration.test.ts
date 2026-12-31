import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CoreErrorType,
  createSessionId,
  SessionEventType,
  type FileSystemPort,
  type MessagePart,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
  type TodoItem,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";
import {
  checkSelection,
  checklistDraft,
  checklistModel,
  checklistStop,
  checklistStore,
  createChecklistQuestion,
} from "./todo-interaction.test-support.js";

const reminder = "Before your final reply";
const initial = Array.from(
  { length: 6 },
  (_, i): TodoItem => ({
    content: i === 5 ? "Remove the scheduled job and verify" : `Preparation ${i}`,
    status: i === 5 ? "in_progress" : "completed",
    priority: "medium",
  }),
);
const done = initial.map((item): TodoItem => ({ ...item, status: "completed" }));
const resumeInstruction = "The checklist update is complete.";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const scenario of [
    "verified",
    "blocked",
    "multi-step",
    "text-only",
    "cancel",
    "refusal",
    "reasoning",
    "refresh-skip",
    "refresh-resubmit",
    "progress-continue",
    "progress-repeat",
    "progress-blocked",
    "progress-confirm",
    "progress-answer",
    "progress-draft-answer",
    "progress-complete",
  ] as const) {
    test(`${deliveryKind}: reconcile a checklist, ${scenario}`, async (t) => {
      const verified = scenario !== "blocked";
      const cancel = scenario === "cancel" ? new AbortController() : undefined;
      const multi = ["multi-step", "text-only", "cancel", "refusal", "reasoning"].includes(
        scenario,
      );
      const progress = scenario.startsWith("progress-");
      const draftAnswer = scenario === "progress-draft-answer";
      const question = scenario.endsWith("-answer") ? createChecklistQuestion() : undefined;
      const refresh = progress || scenario === "refresh-skip" || scenario === "refresh-resubmit";
      const transition =
        deliveryKind === "desktop-continuous"
          ? "已完成预检与输入核对，接下来运行专项测试和完整门禁。"
          : "Preflight is complete. Next, I will run the tests.";
      const resubmit = scenario === "refresh-resubmit";
      const root = await mkdtemp(join(tmpdir(), "lcode-todo-completion-"));
      let runtime: AgentRuntime;
      t.after(async () => {
        try {
          await runtime?.closeBrowserSession();
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      });
      const writes: TodoItem[][] = [];
      const requests: string[] = [];
      const exposed: string[][] = [];
      const events: SessionEvent[] = [];
      const persisted: unknown[] = [];
      const parts: MessagePart[] = [];
      const shellSteps: number[] = [];
      const deleted: string[] = [];
      const sessionStore = checklistStore(writes, parts, persisted);
      const next = (request: ModelTextRequest): ModelTextResult => {
        const body = JSON.stringify(request.messages);
        requests.push(body);
        exposed.push((request.tools ?? []).map((tool) => tool.name));
        const step = requests.length;
        const call = (name: string, input: Record<string, unknown>): ModelTextResult => ({
          text: "",
          usage: {},
          finishReason: "tool-calls",
          toolCalls: [{ id: `fixture-${step}`, name, input }],
        });
        if (refresh) {
          const todo = { id: `todo-${step}`, name: "TodoWrite", input: { todos: initial } };
          const shell = { id: "not-run", name: "Bash", input: { command: "echo fixture" } };
          if (step <= 6) {
            const lookup = {
              id: `lookup-${step}`,
              name: "Glob",
              input: { pattern: `fixture-${step}.*` },
            };
            return {
              text: "",
              usage: {},
              finishReason: "tool-calls",
              toolCalls: step === 1 ? [todo, lookup] : [lookup],
            };
          }
          if (progress) {
            // 待办专步返回后，正常请求可能先只给出下一步预告。真实阻塞和确认不能被当作预告。
            const stop = (text: string): ModelTextResult => ({
              text,
              usage: {},
              finishReason: "stop",
            });
            if (step === 7 && draftAnswer) return stop(checklistDraft);
            if (step === 7)
              return call("TodoWrite", {
                todos: scenario === "progress-complete" ? done : initial,
              });
            if (step === 8) {
              if (question) return call("AskUserQuestion", checkSelection);
              if (scenario === "progress-blocked")
                return stop("验证受阻，SSH 连接失败。下一步执行测试需要先恢复连接。");
              if (scenario === "progress-confirm")
                return stop("已检查完毕，下一步执行测试。是否继续？");
              if (scenario === "progress-complete") return stop("All checks passed.");
              return stop(transition);
            }
            if (scenario === "progress-repeat" && step === 9) return stop(transition);
            if (step === 9) return call("Bash", shell.input);
            if (step === 10) return call("TodoWrite", { todos: done });
            return stop("All checks passed.");
          }
          if (step === 7) {
            // 模拟模型忽略待办专用指令，把工作命令放在清单调用之前或之后。
            return {
              text: "",
              usage: {},
              finishReason: "tool-calls",
              toolCalls: resubmit ? [todo, shell] : [shell, todo],
            };
          }
          if (step === 8 && resubmit) return call("Bash", shell.input);
          return { text: "Checked.", usage: {}, finishReason: "stop" };
        }
        if (multi) {
          if (step <= 3) {
            return {
              text: "",
              usage: {},
              finishReason: "tool-calls",
              toolCalls: Array.from({ length: step < 3 ? 2 : 1 }, (_, i) => ({
                id: `lookup-${step}-${i}`,
                name: "Glob",
                input: { pattern: `fixture-${step}-${i}.*` },
              })),
            };
          }
          if (step === 4 && (scenario === "refusal" || scenario === "reasoning"))
            return checklistStop(scenario);
          if (step === 4 && (scenario === "text-only" || cancel)) return checklistStop("end_turn");
          if (scenario === "reasoning")
            return { text: "Recovered.", usage: {}, finishReason: "stop" };
          if (step === 4 && exposed.at(-1)?.length === 1 && body.includes("Create the checklist"))
            return { ...call("TodoWrite", { todos: initial }), text: checklistDraft };
          if (step === 5) return call("CronDelete", { id: "scheduled-job" });
          if (step === 6) return call("CronList", {});
          if (step === 7 && body.includes(reminder)) return call("TodoWrite", { todos: done });
          return { text: "Done.", usage: {}, finishReason: "stop" };
        }
        if (step === 1) return call("TodoWrite", { todos: initial });
        if (step === 2) return call("CronDelete", { id: "scheduled-job" });
        if (step === 3 && verified) return call("CronList", {});
        if (step === 4 && verified && body.includes(reminder))
          return call("TodoWrite", { todos: done });
        if (!verified && step === 4) return call("CronList", {});
        return { text: verified ? "Verified." : "Unverified.", usage: {}, finishReason: "stop" };
      };
      const model = checklistModel(next, deliveryKind === "desktop-continuous", cancel);
      runtime = new AgentRuntime(
        createSessionId(),
        {
          clientMode: deliveryKind,
          deliveryKind,
          workingDirectory: root,
          mode: "yolo",
          taskType: "interactive",
          modelSelection: { providerId: "fixture", modelId: "fixture" },
          compact: { enabled: false },
          memory: { enabled: false },
          mcp: { enabled: false },
          subagents: { enabled: false },
          titleGeneration: { enabled: false },
          modelStreaming: deliveryKind === "desktop-continuous" || cancel ? "on" : "off",
          toolAllowlist: [
            "CronDelete",
            "CronList",
            "TodoWrite",
            "Glob",
            ...(refresh ? ["Bash"] : []),
            ...(question ? ["AskUserQuestion"] : []),
          ],
          nativeSearchEnhancementsEnabled: false,
        },
        {
          modelFactory: () => model,
          ...(question && { permissionBroker: question.permissionBroker }),
          executionPort: {
            async run() {
              shellSteps.push(requests.length);
              const empty = { text: "", bytes: 0, truncated: false };
              return {
                status: "completed",
                exitCode: 0,
                stdout: empty,
                stderr: empty,
                durationMs: 1,
                timedOut: false,
                cancelled: false,
                startedAt: new Date(),
                completedAt: new Date(),
              };
            },
          },
          fileSystemPort: {
            searchFiles: async () => ({ files: [], truncated: false, durationMs: 1 }),
          } as unknown as FileSystemPort,
          sessionStore,
          automationPort: {
            create: async () => assert.fail("unexpected create"),
            update: async () => assert.fail("unexpected update"),
            list: async () => [],
            delete: async ({ id }) => {
              deleted.push(id);
              return verified;
            },
          },
          eventStore: {
            append: async (event: SessionEvent) => {
              const stored = { ...event, sequenceNumber: events.length + 1 };
              events.push(stored);
              return stored;
            },
            getEvents: async () => events,
          } as never,
        },
      );
      (
        runtime as unknown as { ensureContextInitialized(): Promise<void> }
      ).ensureContextInitialized = async () => {};
      const run = (text: string) =>
        runtime.executeTurn(text, undefined, { abortSignal: cancel?.signal ?? t.signal });
      const turn = run("Remove the scheduled job.");
      if (question) await question.waitForAnswer(turn, requests, events);
      else if (cancel) await assert.rejects(turn, { type: CoreErrorType.TurnCancelled });
      else await turn;
      for (const log of [events, persisted, requests]) {
        assert.ok(!JSON.stringify(log).includes(checklistDraft));
      }
      if (cancel || scenario === "refusal") {
        assert.equal(requests.length, 4);
        assert.deepEqual(deleted, []);
        if (!cancel) assert.ok(JSON.stringify(persisted).includes("Declined."));
        return;
      }
      if (refresh) {
        assert.deepEqual(exposed[6], ["TodoWrite"]);
        assert.match(requests[6]!, /Update the checklist/);
        assert.deepEqual(exposed[7], exposed[0]);
        assert.ok(exposed[7]!.includes("Bash"));
        if (progress) {
          if (draftAnswer) {
            assert.deepEqual(writes, [initial, done]);
            assert.deepEqual(shellSteps, [9]);
            assert.match(requests[7]!, /checklist step has ended/);
            assert.equal(events.filter((e) => e.type === SessionEventType.TurnComplete).length, 1);
            return;
          }
          const resumed = scenario === "progress-continue" || Boolean(question);
          const completed = scenario === "progress-complete";
          assert.equal(requests.length, resumed ? 11 : scenario === "progress-repeat" ? 9 : 8);
          assert.deepEqual(shellSteps, resumed ? [9] : []);
          assert.deepEqual(
            writes,
            resumed ? [initial, initial, done] : [initial, completed ? done : initial],
          );
          assert.equal(events.filter((e) => e.type === SessionEventType.TurnComplete).length, 1);
          const started = events.filter((e) => e.type === SessionEventType.ToolCallStarted);
          assert.equal(started.filter((e) => e.payload.toolName === "Glob").length, 6);
          assert.ok(!events.some((e) => e.type === SessionEventType.ToolCallError));
          assert.equal(requests[7]!.split(resumeInstruction).length - 1, completed ? 0 : 1);
          assert.ok(!JSON.stringify([persisted, events]).includes(resumeInstruction));
          if (resumed || scenario === "progress-repeat") {
            assert.deepEqual(exposed[8], exposed[0]);
            if (!question) assert.ok(requests[8]!.includes(transition));
          }
          return;
        }
        assert.deepEqual(writes, [initial, initial]);
        const failures = events.filter((event) => event.type === SessionEventType.ToolCallError);
        assert.deepEqual(
          failures.map((event) => event.payload.toolCallId),
          ["not-run"],
        );
        assert.deepEqual(shellSteps, resubmit ? [8] : []);
        assert.equal(failures[0]!.payload.error.type, "todo_review_required");
        assert.match(requests[7]!, /not executed/i);
        assert.match(requests[7]!, /next normal request/i);
        assert.doesNotMatch(requests[7]!, /ToolSearch/);
        assert.ok(
          !events.some(
            (event) =>
              (event.type === SessionEventType.ToolCallStarted ||
                event.type === SessionEventType.PermissionRequested) &&
              event.payload.toolCallId === "not-run",
          ),
        );
        const part = parts.find(
          (item) =>
            item.type === "tool" && item.callID === "not-run" && item.state.status === "error",
        );
        assert.ok(part?.type === "tool" && part.state.status === "error");
        assert.equal(part.state.metadata?.errorType, "todo_review_required");
        return;
      }
      if (multi) {
        assert.deepEqual(exposed[3], ["TodoWrite"]);
        assert.deepEqual(exposed[4], exposed[0]);
        if (scenario === "reasoning") {
          assert.equal(requests.length, 5);
          assert.ok(JSON.stringify(persisted).includes("Recovered."));
          return;
        }
        assert.ok(JSON.stringify(persisted).includes("Done."));
        assert.ok(JSON.stringify(events).includes("Done."));
        if (scenario === "text-only") {
          assert.deepEqual(writes, []);
          assert.deepEqual(deleted, ["scheduled-job"]);
          assert.equal(requests.length, 7);
          assert.equal(events.filter((e) => e.type === SessionEventType.TurnComplete).length, 1);
          return;
        }
        assert.deepEqual(writes, [initial, done]);
        assert.deepEqual(deleted, ["scheduled-job"]);
        assert.equal(requests.length, 8);
        await run("Thanks.");
        assert.deepEqual(exposed[8], exposed[0]);
        assert.equal(requests.length, 9);
        assert.ok(!requests[8]!.includes("Create the checklist"));
        assert.ok(!JSON.stringify([persisted, events]).includes("Create the checklist"));
        return;
      }
      assert.deepEqual(deleted, ["scheduled-job"]);
      assert.deepEqual(writes[0], initial);
      const afterWork = requests[2]!;
      assert.equal(
        afterWork.split(reminder).length - 1,
        1,
        "check the current plan before replying",
      );
      assert.ok(afterWork.lastIndexOf("fixture-2") >= 0);
      assert.ok(afterWork.lastIndexOf("fixture-2") < afterWork.indexOf(reminder));
      assert.ok(afterWork.slice(afterWork.indexOf(reminder)).includes("TodoWrite"));
      assert.ok(afterWork.includes("5/6"));
      assert.deepEqual(writes, verified ? [initial, done] : [initial]);
      assert.equal(requests.length, verified ? 5 : 3);
      if (!verified) {
        await run("List the jobs.");
        assert.equal(requests.length, 5);
        assert.deepEqual(writes, [initial]);
        assert.ok(requests.slice(3).every((body) => !body.includes(reminder)));
      } else {
        // 下一次查询和完成后的回复保留既有前缀，不在最新结果之后重复或平移核对提示。
        for (const body of requests.slice(3)) {
          assert.equal(body.split(reminder).length - 1, 1);
          assert.ok(body.indexOf(reminder) < body.indexOf("fixture-3"));
        }
        assert.ok(requests[4]!.includes("fixture-4"));
      }
      assert.ok(!JSON.stringify(persisted).includes(reminder));
      assert.ok(!JSON.stringify(events).includes(reminder));
      assert.equal(
        events.filter((e) => e.type === SessionEventType.TurnComplete).length,
        verified ? 1 : 2,
      );
    });
  }
}
