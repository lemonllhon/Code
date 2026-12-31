import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MessageChannel } from "node:worker_threads";
import type { MessagePortMain } from "electron";
import { ChannelServer, Event, MessagePortProtocol, ProxyChannel } from "@lcode/rpc";
import { ICuaPermissionService, ILCodeAgentService, IVoiceInputService } from "@lcode/services";
import { createDesktopAssistantHostBridge } from "./desktopAssistantHostBridge.js";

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

function fixture(t: TestContext, pauseAt: "query" | "sendText" | "createSession") {
  const { port1, port2 } = new MessageChannel();
  const protocol = new MessagePortProtocol(port2);
  const server = new ChannelServer(protocol, "host");
  const calls: string[] = [];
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
        envelope: { type: string; commandId: string };
      }) {
        calls.push(envelope.type);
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
    callbacks: { onNavigate: async () => ({ accepted: true }), onSessionCreated: () => true },
  });
  t.after(() => {
    resume.resolve();
    bridge.dispose();
    server.dispose();
    protocol.disconnect();
  });
  return { port: bridge.hostPort, calls, entered: entered.promise, resume: resume.resolve };
}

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
