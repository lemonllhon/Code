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
  pauseAt: "query" | "sendText" | "createSession" | "initialSettings",
) {
  const { port1, port2 } = new MessageChannel();
  const protocol = new MessagePortProtocol(port2);
  const server = new ChannelServer(protocol, "host");
  const calls: string[] = [];
  const models: unknown[] = [];
  const changed = new Emitter<void>();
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
      async helloConversationV4() {},
      async initializeConversationV4() {},
      async sendConversationCommandV4({
        envelope,
      }: {
        envelope: { type: string; commandId: string; payload?: { modelSelection?: unknown } };
      }) {
        calls.push(envelope.type);
        if (envelope.type === "sendText") models.push(envelope.payload?.modelSelection);
        await pause(envelope.type);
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
      onSessionCreated: () => true,
      onVoiceConfigChanged: () => refresh.resolve(),
    },
  });
  t.after(() => {
    resume.resolve();
    bridge.dispose();
    changed.dispose();
    server.dispose();
    protocol.disconnect();
  });
  return {
    port: bridge.hostPort,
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
test("an in-flight guide settles with its original turn and cannot block a new draft", () => {
  const control = createAssistantSubmissionControl(async () => {
    throw Error("unexpected stop");
  });
  const pending = control.begin(submit, true);
  pending.onDispatch("session", "guide");
  pending.settle("accepted");
  control.observe({
    workspaceKey: "/test",
    sessionId: "session",
    phase: "completed",
    lastSettledInputCommandId: "original",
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
