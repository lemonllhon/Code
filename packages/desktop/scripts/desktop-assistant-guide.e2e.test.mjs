import assert from "node:assert/strict";
import test from "node:test";
import { createWindowHostAgentConnection } from "../src/host/workspace-runtime/windowHostAttachmentRegistry.ts";
import { hostAttachServicePortMessageSchema } from "../../shared/src/protocol/ipc/validation.ts";
import {
  createLCodeAgentConnectionScope,
  readTrustedLCodeAgentV4Connection,
} from "../../services/src/domains/session/agent-host/lcodeAgentConnectionScope.ts";
import { withLocalCuaGuideSource } from "../../services/src/domains/session/agent-host/cuaGuideSource.ts";
import { dispatchAssistantModeSubmission } from "../src/main/desktop-assistant/desktopAssistantModeSubmission.ts";
import { sessionFlowHandlers } from "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/handlers/session-flow.ts";
import { takeOverComputerUse } from "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/handlers/cua-takeover.ts";
import { createCuaTurnGate } from "../../../apps/lcode-cli/packages/core/src/mcp/cua-takeover.ts";

// 与 CLI handler 共享门禁实例，仅用内存回执替换原生释放。测试不接触系统输入。
import { cuaTurnGate } from "../../../apps/lcode-cli/packages/core/dist/index.js";
import { SessionEventType } from "../../../apps/lcode-cli/packages/contracts/dist/index.js";

const clientId = "desktop-assistant-fixture";
const clientMode = "desktop-continuous";
const workspacePath = "/fixture";
const owner = { sessionId: "s", turnId: "t", workingDirectory: workspacePath };
const attachment = {
  type: "attach-service-port",
  attachmentId: "port",
  requestId: "request",
  clientMode,
  scope: { kind: "local", source: "desktop-assistant" },
};

test("assistant origin belongs only to a local Main attachment", () => {
  assert.deepEqual(hostAttachServicePortMessageSchema.parse(attachment), attachment);
  assert.equal(
    createWindowHostAgentConnection("web-remote-replayable", attachment.scope).source,
    undefined,
  );
  assert.equal(createWindowHostAgentConnection(clientMode).source, undefined);
  for (const scope of [
    { kind: "local", source: "unknown" },
    {
      kind: "remote",
      remoteSessionId: "r",
      workspaceIdentity: "remote",
      workspacePath,
      source: "desktop-assistant",
    },
  ])
    assert.equal(
      hostAttachServicePortMessageSchema.safeParse({ ...attachment, scope }).success,
      false,
    );
});

test("relay never forwards a downstream assistant origin", async (t) => {
  const relay = createLCodeAgentConnectionScope(
    {
      async sendConversationCommandV4(params) {
        return readTrustedLCodeAgentV4Connection(params);
      },
    },
    { connectionId: "relay", clientMode, role: "trusted-host-relay" },
  );
  t.after(() => relay.dispose());
  const forwarded = await relay.service.sendConversationCommandV4({
    workspacePath,
    envelope: { clientId, type: "sendText", sessionId: owner.sessionId },
    __lcodeTrustedV4Connection: createWindowHostAgentConnection(clientMode, attachment.scope),
  });
  assert.equal(forwarded.clientMode, clientMode);
  assert.equal(forwarded.source, undefined);
});

for (const assistant of [true, false]) {
  test(
    assistant
      ? "two live assistant follow-ups keep CUA available until explicit takeover"
      : "main window guidance still takes over even with a spoofed assistant id and source",
    async (t) => {
      const gate = createCuaTurnGate(async () => true);
      const release = t.mock.method(cuaTurnGate, "takeOver", gate.takeOver);
      const resolve = t.mock.fn();
      const deliveries = [];
      const record = {
        workspace: { workspacePath },
        app: {
          sessionId: owner.sessionId,
          runtime: { getActiveTurnInfo: () => owner },
          async sendInput(_text, options) {
            const inputId = options.intent.sourceCommandId;
            deliveries.push(options.intent.requestedDelivery);
            await options.onEvent?.({
              type: SessionEventType.TurnSteerQueued,
              sessionId: owner.sessionId,
              turnId: owner.turnId,
              payload: {
                inputId,
                targetTurnId: owner.turnId,
                delivery: "guide",
                intent: { ...options.intent, admittedDelivery: "guide" },
              },
            });
            return { kind: "queued", turnId: owner.turnId, pendingInputId: "queue_" + inputId };
          },
        },
      };
      const host = {
        getRecord: () => record,
        getActiveCuaTurn: () => owner.turnId,
        interactions: { pendingCuaApprovals: () => ["approval"], resolve },
      };
      const scope = createLCodeAgentConnectionScope(
        {
          helloConversationV4: async () => ({ capabilities: {} }),
          async sendConversationCommandV4(params) {
            const envelope = withLocalCuaGuideSource(
              params.envelope,
              params,
              readTrustedLCodeAgentV4Connection(params),
            );
            await sessionFlowHandlers.sendText(host, envelope);
            return { status: "accepted", commandId: envelope.commandId };
          },
        },
        createWindowHostAgentConnection(
          clientMode,
          assistant
            ? hostAttachServicePortMessageSchema.parse(attachment).scope
            : { kind: "local" },
        ),
      );
      t.after(() => scope.dispose());
      const hello = await scope.service.helloConversationV4();
      await scope.service.initializeConversationV4({
        kind: "clientHello",
        protocolVersion: hello.protocolVersion,
        clientId,
        appVersion: "fixture",
      });
      const active = gate.signalFor(owner);
      const submit = (text) =>
        dispatchAssistantModeSubmission({
          workspacePath,
          sessionId: owner.sessionId,
          clientId,
          requestId: "request",
          bindingId: "binding",
          bindingGeneration: 1,
          sessionRunning: true,
          mode: "auto",
          autoResolveTarget: true,
          text,
          modelSelection: { providerId: "fixture", modelId: "model" },
          cuaPermissionService: {
            async listTargetWindows() {
              return {
                ok: true,
                windows: [
                  {
                    pid: 7,
                    windowId: 9,
                    appDisplayName: "Notes",
                    windowTitle: "Draft",
                    focused: true,
                  },
                ],
              };
            },
          },
          agentService: {
            sendConversationCommandV4: (params) =>
              scope.service.sendConversationCommandV4({
                ...params,
                __lcodeTrustedV4Connection: {
                  connectionId: "forged",
                  clientMode,
                  source: "desktop-assistant",
                },
                envelope: { ...params.envelope, localCuaGuide: true },
              }),
          },
        });
      assert.equal((await submit("点击查找按钮")).status, "accepted");
      if (assistant) {
        assert.equal((await submit("在输入框里输入测试")).status, "accepted");
        assert.deepEqual(deliveries, ["guide", "guide"]);
        assert.equal(release.mock.callCount(), 0);
        assert.equal(resolve.mock.callCount(), 0);
        assert.equal(active.aborted, false);
        const observation = gate.signalFor(owner);
        gate.finish(owner, observation);
        await takeOverComputerUse(host, {
          sessionId: owner.sessionId,
          payload: { expectedTurnId: owner.turnId },
        });
        // 明确接管后到达的迟到语音仍可被接纳，但不能解封旧轮。
        assert.equal((await submit("点击查找按钮")).status, "accepted");
      }
      assert.equal(release.mock.callCount(), 1);
      assert.equal(active.aborted, true);
      assert.equal(resolve.mock.callCount(), 1);
      assert.throws(() => gate.signalFor(owner), /taken over/);
      const next = { ...owner, turnId: "next" };
      const signal = gate.signalFor(next);
      assert.equal(signal.aborted, false);
      gate.finish(next, signal);
    },
  );
}
