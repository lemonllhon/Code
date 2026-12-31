import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MessageChannel } from "node:worker_threads";
import type { MessagePortMain } from "electron";
import { ChannelServer, Emitter, Event, MessagePortProtocol, ProxyChannel } from "@lcode/rpc";
import {
  ICuaPermissionService,
  ILCodeAgentService,
  IModelSelectionService,
  ISettingService,
  IVoiceInputService,
} from "@lcode/services";
import { progressFrames, runningControl } from "./testing/progressFrames.js";
import type { ConversationTopicWireCandidate } from "@lcode/shared/lcode-protocol-v4";
import { createDesktopAssistantHostBridge } from "./desktopAssistantHostBridge.js";

import { createAssistantSubmissionControl } from "./desktopAssistantSubmissionControl.js";

const submit = {
  ownerHostId: "host",
  workspacePath: "/test",
  sessionId: "session",
  bindingId: "binding",
  bindingGeneration: 1,
  requestId: "first",
  text: "输入一行文字",
  mode: "auto",
} as const;

function fixture(
  t: TestContext,
  pauseAt: "query" | "sendText" | "takeOverComputerUse" | "createSession" | "initialSettings",
  failRelease = false,
  submitFailure?: string,
) {
  const { port1, port2 } = new MessageChannel();
  const protocol = new MessagePortProtocol(port2);
  const server = new ChannelServer(protocol, "host");
  const calls: string[] = [];
  const models: unknown[] = [];
  const messages: {
    text: string;
    requestedDelivery: string;
    toolDisallowlist?: string[];
    modelSelection?: unknown;
  }[] = [];
  const changed = new Emitter<void>();
  const wires = new Emitter<ConversationTopicWireCandidate>();
  const frames = progressFrames((w) => wires.fire(w), "session", "test");
  const started = Promise.withResolvers<void>();
  const updated = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<void>();
  let settings: object = {
    desktopAssistant: { modelSelection: { providerId: "fixture", modelId: "old" } },
  };
  let first = true;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pause = async (at: string) => {
    if (at !== pauseAt) return;
    entered.resolve();
    await resume.promise;
  };
  server.registerChannel(IVoiceInputService.channelName, {
    call: async () => {
      throw new Error("Unexpected voice call");
    },
    listen: () => Event.None,
  });
  server.registerChannel(
    ISettingService.channelName,
    ProxyChannel.fromService({
      async get() {
        const snapshot = settings;
        if (first) {
          first = false;
          await pause("initialSettings");
        }
        return snapshot;
      },
      async update(patch: object) {
        settings = { ...settings, ...patch };
      },
    }),
  );
  server.registerChannel(
    IModelSelectionService.channelName,
    ProxyChannel.fromService({
      onDidChange: changed.event,
      async getView() {
        return {
          revision: 1,
          providers: [
            {
              providerId: "fixture",
              config: { api: { type: "openai-responses" } },
              models: ["old", "new"].map((modelId) => ({
                modelId,
                config: { optionSpecs: { reasoningLevel: { values: ["medium"] } } },
              })),
            },
          ],
        };
      },
    }),
  );
  server.registerChannel(
    ICuaPermissionService.channelName,
    ProxyChannel.fromService({
      async listTargetWindows(
        _path: string,
        _identity: string | undefined,
        options: { foregroundOnly: boolean },
      ) {
        assert.equal(options.foregroundOnly, true);
        await pause("query");
        return {
          ok: true,
          pointerContextAvailable: false,
          windows: [
            { pid: 42, windowId: 7, appDisplayName: "Notes", windowTitle: "Draft", focused: true },
          ],
        };
      },
    }),
  );
  server.registerChannel(
    ILCodeAgentService.channelName,
    ProxyChannel.fromService({
      onDynamicCuaTakeoverState: () => Event.None,
      onDynamicConversationFrame: () => wires.event,
      async subscribeConversationV4({ sessionId }: { sessionId: string }) {
        if (sessionId === "session") frames.snapshot();
        return { ack: { subscriptionId: "test" } };
      },
      async unsubscribeConversationV4() {},
      async helloConversationV4() {},
      async initializeConversationV4() {},
      async sendConversationCommandV4({
        envelope,
      }: {
        envelope: { type: string; commandId: string; payload?: (typeof messages)[number] };
      }) {
        calls.push(envelope.type);
        if (envelope.type === "sendText") messages.push(envelope.payload!);
        if (envelope.type === "sendText") models.push(envelope.payload?.modelSelection);
        await pause(envelope.type);
        if (submitFailure && envelope.type === "sendText")
          return { status: "failed", reasonCode: submitFailure, commandId: envelope.commandId };
        if (failRelease && envelope.type === "takeOverComputerUse")
          return { status: "rejected", reasonCode: "fault.command.cuaReleaseUnconfirmed" };
        return {
          status: "accepted",
          commandId: envelope.commandId,
          ...(envelope.type === "createSession"
            ? { result: { type: "createSession", sessionId: "new" } }
            : {}),
        };
      },
    }),
  );
  const bridge = createDesktopAssistantHostBridge({
    attachment: {
      ownerHostId: "host",
      port: {
        on: port1.addEventListener.bind(port1),
        off: port1.removeEventListener.bind(port1),
        start: () => port1.start(),
        close: () => port1.close(),
        postMessage: (data: Uint8Array) => port1.postMessage(data),
      } as unknown as MessagePortMain,
      detach: () => port1.close(),
    },
    callbacks: {
      onNavigate: async () => ({ accepted: true }),
      onSessionProgress: (update) => {
        if (update.phase === "running") started.resolve();
        else updated.resolve();
      },
      onSessionCreated: (target) => {
        bridge.watchSession(target);
        return true;
      },
      onVoiceConfigChanged: () => refresh.resolve(),
    },
  });
  t.after(() => {
    resume.resolve();
    bridge.dispose();
    wires.dispose();
    changed.dispose();
    server.dispose();
    protocol.disconnect();
  });
  return {
    port: bridge.hostPort,
    frames,
    watch: () => {
      bridge.watchSession(submit);
      return started.promise;
    },
    updated: updated.promise,
    messages,
    calls,
    entered: entered.promise,
    resume: resume.resolve,
    read: bridge.readVoiceSummary,
    models,
    changeModels: () => changed.fire(),
    refreshed: refresh.promise,
  };
}

test(
  "model notifications request a refresh, but delayed settings cannot undo a confirmed pick",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, "initialSettings");
    const earlier = f.read();
    await f.entered;
    f.changeModels();
    await f.refreshed;
    const selection = { providerId: "fixture", modelId: "new" };
    assert.equal((await f.port.selectModel?.({ selection }))?.status, "accepted");
    assert.deepEqual((await f.read()).selectedModel, selection);
    f.resume();
    await earlier;
    await f.port.submitText(submit);
    assert.deepEqual(f.models, [{ ...selection, options: { reasoningLevel: "medium" } }]);
  },
);

for (const phase of ["query", "createSession"] as const) {
  test(
    "stop invalidates pending voice submission during " + phase + " without blocking the next one",
    { timeout: 5000 },
    async (t) => {
      const f = fixture(t, phase);
      const pending = f.port.submitText({
        ...submit,
        sessionId: phase === "query" ? "session" : "draft-local-session",
      });
      await f.entered;
      await f.port.stopExecution({ ...submit, expectedForegroundExecutionId: "exec" });
      f.resume();
      assert.equal((await pending).status, "rejected");
      assert.deepEqual(f.calls, phase === "query" ? ["stop"] : ["createSession", "stop"]);
      assert.equal((await f.port.submitText({ ...submit, requestId: "next" })).status, "accepted");
      assert.equal(f.calls.filter((type) => type === "sendText").length, 1);
    },
  );
}

test(
  "takeover while awaiting the submission ack never replays a dispatched action",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, "sendText");
    const pending = f.port.submitText(submit);
    await f.entered;
    await f.port.takeOverComputerUse({ ...submit, expectedTurnId: "turn", clientId: "user" });
    f.resume();
    assert.equal((await pending).status, "accepted");
    assert.deepEqual(f.calls, ["sendText", "takeOverComputerUse"]);
  },
);

test(
  "cancelling a pending submission invalidates only the matching request",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, "query");
    const pending = f.port.submitText(submit);
    await f.entered;
    assert.equal(
      (await f.port.cancelSubmission!({ ...submit, expectedSubmitRequestId: "other" })).status,
      "stale",
    );
    assert.equal(
      (
        await f.port.cancelSubmission!({
          ...submit,
          bindingGeneration: 2,
          expectedSubmitRequestId: submit.requestId,
        })
      ).status,
      "stale",
    );
    assert.deepEqual(
      await f.port.cancelSubmission!({ ...submit, expectedSubmitRequestId: submit.requestId }),
      { status: "accepted", reasonCode: "submission_cancelled" },
    );
    f.resume();
    assert.equal((await pending).status, "rejected");
    assert.deepEqual(f.calls, []);
    assert.equal((await f.port.submitText({ ...submit, requestId: "second" })).status, "accepted");
  },
);

test("a pending cancellation stops only its own dispatched command after a matching foreground projection", async () => {
  const stopped: string[] = [];
  const control = createAssistantSubmissionControl(async (target) => {
    stopped.push(target.sessionId + "/" + target.expectedForegroundExecutionId);
    return { status: "accepted" };
  });
  const pending = control.begin(submit);
  pending.onDispatch("session", "command-1");
  pending.settle("accepted");
  const cancel = { ...submit, expectedSubmitRequestId: submit.requestId };
  const receipt = control.cancel(cancel);
  const repeat = control.cancel(cancel);
  const update = {
    workspaceKey: "/test",
    sessionId: "session",
    phase: "running" as const,
    activeSourceCommandId: "command-1",
    activeForegroundExecutionId: "exec",
  };
  control.observe({ ...update, sessionId: "different" });
  control.observe({ ...update, workspaceKey: "remote" });
  control.observe({ ...update, activeSourceCommandId: "different" });
  assert.deepEqual(stopped, []);
  control.observe(update);
  control.observe(update);
  assert.equal((await receipt).status, "accepted");
  assert.equal((await repeat).status, "accepted");
  assert.deepEqual(stopped, ["session/exec"]);
  control.observe({ ...update, phase: "completed", lastSettledInputCommandId: "command-1" });
  assert.equal((await control.cancel(cancel)).status, "stale");
  control.observe({
    ...update,
    activeForegroundExecutionId: "new",
    activeSourceCommandId: "command-2",
  });
  assert.deepEqual(stopped, ["session/exec"]);
});

test("cancelled sendText rejection cannot carry over into the next session", async () => {
  const control = createAssistantSubmissionControl(async () => {
    throw Error("unexpected stop");
  });
  const pending = control.begin(submit);
  pending.onDispatch("session", "command");
  const receipt = control.cancel({ ...submit, expectedSubmitRequestId: submit.requestId });
  pending.settle("rejected");
  assert.equal((await receipt).reasonCode, "submission_cancelled");
  assert.equal(control.hasDispatched(), false);
});
test("上一轮结束不能误删新指令的停止凭据", () => {
  const control = createAssistantSubmissionControl(async () => {
    throw Error("unexpected stop");
  });
  const pending = control.begin(submit);
  pending.onDispatch("session", "replacement");
  pending.settle("accepted");
  control.observe({
    workspaceKey: "/test",
    sessionId: "session",
    phase: "completed",
    lastSettledInputCommandId: "original",
  });
  assert.equal(control.hasDispatched(), true);
  control.observe({
    workspaceKey: "/test",
    sessionId: "session",
    phase: "completed",
    lastSettledInputCommandId: "replacement",
  });
  assert.equal(control.hasDispatched(), false);
});

test("a broken projection returns unconfirmed and never recycles the stop into another request", async () => {
  const stopped: string[] = [];
  const control = createAssistantSubmissionControl(async (input) => {
    stopped.push(input.expectedForegroundExecutionId);
    return { status: "accepted" };
  });
  const pending = control.begin(submit);
  pending.onDispatch("session", "command");
  pending.settle("accepted");
  control.observe({ workspaceKey: "/test", sessionId: "session", phase: "disconnected" });
  const result = await control.cancel({ ...submit, expectedSubmitRequestId: submit.requestId });
  assert.equal(result.status, "unconfirmed");
  control.observe({
    workspaceKey: "/test",
    sessionId: "session",
    phase: "running",
    activeSourceCommandId: "new",
    activeForegroundExecutionId: "next",
  });
  assert.deepEqual(stopped, []);
});

test("新指令不等旧窗口查询，旧结果迟到时禁止派发", { timeout: 5000 }, async (t) => {
  const f = fixture(t, "query");
  const old = f.port.submitText(submit);
  await f.entered;
  const latest = await f.port.submitText({
    ...submit,
    mode: "ask",
    requestId: "next",
    text: "现在几点",
  });
  assert.equal(latest.status, "accepted");
  f.resume();
  assert.equal((await old).status, "rejected");
  assert.deepEqual(f.calls, ["sendText"]);
});

test(
  "同一次键鼠释放中连续改口只派发最后一条，不将问答工具权限带到旧轮",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, "takeOverComputerUse");
    const replace = (requestId: string) =>
      f.port.submitText({
        ...submit,
        requestId,
        text: requestId,
        mode: "ask",
        readCuaTurn: () => "turn-A",
      });
    const second = replace("second");
    await Promise.race([f.entered, second]);
    assert.deepEqual(f.calls, ["takeOverComputerUse"]);
    const last = replace("last");
    f.resume();
    assert.equal((await second).status, "rejected");
    assert.equal((await last).reasonCode, "previous_task_interrupted");
    assert.deepEqual(f.calls, ["takeOverComputerUse", "sendText"]);
    assert.equal(f.messages[0]?.text, "last");
    assert.equal(f.messages[0]?.requestedDelivery, "startNow");
    assert.deepEqual(f.messages[0]?.toolDisallowlist, ["*"]);
  },
);

test(
  "等待上一条准入回执期间只保留最新指令，不能等待旧任务执行结束",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, "sendText");
    const first = f.port.submitText(submit);
    await f.entered;
    const second = f.port.submitText({ ...submit, requestId: "second", text: "打开计算器" });
    const third = f.port.submitText({ ...submit, requestId: "third", text: "打开记事本" });
    f.resume();
    assert.equal((await first).status, "accepted");
    assert.equal((await second).status, "rejected");
    assert.equal((await third).status, "accepted");
    assert.deepEqual(
      f.messages.map((m) => m.requestedDelivery),
      ["queue", "startNow"],
    );
    assert.ok(f.messages[1]?.text.startsWith("打开记事本"));
  },
);

test("草稿晋升为真实订阅后，首条指令只发送一次", async (t) => {
  const f = fixture(t, "initialSettings");
  const result = await f.port.submitText({ ...submit, sessionId: "draft-local-session" });
  assert.equal(result.status, "accepted");
  assert.deepEqual(f.calls, ["createSession", "sendText"]);
});

test("窗口查询期间出现的旧轮键鼠任务也要先释放", async (t) => {
  const f = fixture(t, "query");
  let turn: string | undefined;
  const result = f.port.submitText({ ...submit, readCuaTurn: () => turn });
  await f.entered;
  turn = "turn-A";
  f.resume();
  assert.equal((await result).status, "accepted");
  assert.deepEqual(f.calls, ["takeOverComputerUse", "sendText"]);
  assert.equal(f.messages[0]?.requestedDelivery, "startNow");
});

test("目标查询期间助手异常退出，不发送迟到的请求", async (t) => {
  const f = fixture(t, "query");
  let alive = true;
  const result = f.port.submitText({ ...submit, isBindingCurrent: () => alive });
  await f.entered;
  alive = false;
  f.resume();
  assert.equal((await result).status, "rejected");
  assert.deepEqual(f.calls, []);
});

test("旧轮提前退出时，新候选仍等待在途释放回执，释放失败不派发", async (t) => {
  const f = fixture(t, "takeOverComputerUse", true);
  let turn: string | undefined = "turn-A";
  const start = (requestId: string) =>
    f.port.submitText({ ...submit, mode: "ask", requestId, readCuaTurn: () => turn });
  const second = start("second");
  await f.entered;
  turn = undefined;
  const third = start("third");
  await new Promise((resolve) => setImmediate(resolve));
  f.resume();
  assert.equal((await second).status, "rejected");
  assert.equal((await third).reasonCode, "fault.command.cuaReleaseUnconfirmed");
  assert.deepEqual(f.calls, ["takeOverComputerUse"]);
});

test("等待释放期间按停止，不得继续发起抢占", async (t) => {
  const f = fixture(t, "takeOverComputerUse");
  const second = f.port.submitText({ ...submit, readCuaTurn: () => "turn-A" });
  await f.entered;
  await f.port.stopExecution({ ...submit, expectedForegroundExecutionId: "execution-A" });
  f.resume();
  assert.equal((await second).status, "rejected");
  assert.deepEqual(f.calls, ["takeOverComputerUse", "stop"]);
});

test("已观察到上条命令运行时无需再等迟到的提交回执", { timeout: 1500 }, async () => {
  const control = createAssistantSubmissionControl(async () => ({ status: "accepted" }));
  const first = control.begin(submit);
  first.onDispatch("session", "first-id");
  const next = control.begin({ ...submit, requestId: "next" });
  const ready = next.waitForAdmission();
  control.observe({
    workspaceKey: "/test",
    sessionId: "session",
    phase: "running",
    activeSourceCommandId: "first-id",
    activeForegroundExecutionId: "exec",
  });
  assert.equal(await ready, true);
  next.onDispatch("session", "next-id");
  next.settle("accepted");
  first.settle("accepted");
  assert.equal(control.hasDispatched(), true);
});

test("旧任务退出超时等明确的准入拒绝不应让小窗永久忙碌", async (t) => {
  for (const code of [
    "fault.command.sessionIdleTimeout",
    "fault.command.inputRejected",
    "heldQueueDispositionRequired",
  ]) {
    const f = fixture(t, "initialSettings", false, code);
    const result = await f.port.submitText({ ...submit, readCuaTurn: () => "turn-A" });
    assert.equal(result.status, "rejected");
    assert.equal(result.reasonCode, code);
    assert.equal((await f.port.resetSession!({ ...submit }))?.status, "accepted");
  }
});
test("发送结果不明确时不视为准入拒绝，防止重放", async (t) => {
  const f = fixture(t, "initialSettings", false, "fault.command.executionFailed");
  assert.equal((await f.port.submitText(submit)).status, "unknown");
  assert.equal((await f.port.resetSession!({ ...submit })).status, "rejected");
});

test("窗口查询期间旧任务自行结束，不应误报中断", { timeout: 3000 }, async (t) => {
  const f = fixture(t, "query");
  await f.watch();
  const next = f.port.submitText(submit);
  await f.entered;
  f.frames.deltas({
    op: "state.updated",
    patch: { control: { ...runningControl, phase: "completedSuccess", activeWorks: [] } },
  });
  await f.updated;
  f.resume();
  assert.equal((await next).reasonCode, undefined);
});
test("窗口查询期间出现审批，不能把新指令当作审批或跳过确认", { timeout: 3000 }, async (t) => {
  const f = fixture(t, "query");
  await f.watch();
  const next = f.port.submitText(submit);
  await f.entered;
  f.frames.deltas({
    op: "state.updated",
    patch: {
      pendingInteractions: [
        {
          interactionId: "i",
          kind: "permission",
          createdAt: 1,
          anchorRowId: 2,
          payload: {
            kind: "permission",
            toolName: "ComputerUse",
            toolCallId: "tc",
            summary: "打开页面",
            detail: {},
            options: [{ kind: "allowOnce", label: "允许一次", optionId: "yes" }],
          },
        },
      ],
    },
  });
  await f.updated;
  f.resume();
  assert.equal((await next).reasonCode, "approval_pending");
  assert.deepEqual(f.calls, []);
});
test("同一个执行只请求一次停止，不合并不同会话", async (t) => {
  const f = fixture(t, "initialSettings");
  const stop = (sessionId: string) =>
    f.port.stopExecution({ ...submit, sessionId, expectedForegroundExecutionId: "exec" });
  await Promise.all([stop("session"), stop("session"), stop("other")]);
  assert.deepEqual(f.calls, ["stop", "stop"]);
});

test("首次建会话期间连续发送只创建一个会话，不发送旧请求", async (t) => {
  const f = fixture(t, "createSession");
  const send = (requestId: string) =>
    f.port.submitText({
      ...submit,
      mode: "ask",
      requestId,
      text: requestId,
      sessionId: "draft-local-session",
    });
  const first = send("first");
  await f.entered;
  const next = send("next");
  const latest = send("latest");
  f.resume();
  assert.equal((await first).status, "rejected");
  assert.equal((await next).status, "rejected");
  assert.equal((await latest).status, "accepted");
  assert.deepEqual(f.calls, ["createSession", "sendText"]);
  assert.equal(f.messages[0]?.text, "latest");
});
