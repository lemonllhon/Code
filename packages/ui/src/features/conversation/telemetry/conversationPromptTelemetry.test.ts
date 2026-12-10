import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_AGENT_PROVIDER, type ArmsCustomEventPayload } from "@lcode/shared";
import { setSendFunnelArmsReporter } from "@/features/composer/model/sendFunnelArmsTelemetry.js";
import { buildV4ConversationPromptTelemetryExtraDetail } from "./conversationPromptTelemetry.js";
import { ConversationTelemetrySupervisor } from "./conversationTelemetrySupervisor.js";

test("普通供应商 prompt 遥测保留模型与运行时归属，不再发送套餐身份", () => {
  const detail = buildV4ConversationPromptTelemetryExtraDetail({
    agentProvider: LCODE_AGENT_PROVIDER,
    configProvider: "fixture-api-provider",
    modelName: "fixture-model",
    providerBaseURL: "https://provider.example.test/v1?secret=fixture",
    askMode: "agent",
  });
  assert.equal(detail.agent, LCODE_AGENT_PROVIDER);
  assert.equal(detail.model_provider, "fixture-api-provider");
  assert.equal(detail.provider_name, "provider.example.test");
  assert.equal(
    Object.keys(detail).some((key) => key.startsWith("plan_")),
    false,
  );
  assert.equal(
    Object.values(detail).some((value) => value.includes("secret=")),
    false,
  );
});

test("准备期失败调用 notifyUserInputFailed 立即落定 send_result(fail)，不干等 30s 超时且不覆盖已渲染成功", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events: ArmsCustomEventPayload[] = [];
  setSendFunnelArmsReporter({
    reportArmsCustomEvent: async (payload) => {
      events.push(payload);
    },
  });
  let clock = 1_000;
  const supervisor = new ConversationTelemetrySupervisor({
    platform: {
      reportTelemetryEvent: async () => {},
    } as never,
    workspaceScopeKey: "ws-send-render",
    now: () => clock,
  });
  t.after(() => {
    supervisor.dispose();
    setSendFunnelArmsReporter(null);
  });

  // 场景 1：准备期失败未产出 userInput row，立即以 failed 落定，30s 后不补发 render_timeout
  const failedSeed = supervisor.recordSendClick({
    sessionId: "sess-1",
    trigger: "shortcut",
    seed: { sendTime: clock, extraDetail: {} },
  });
  clock += 50;
  supervisor.awaitSendRender({
    seed: failedSeed,
    sessionId: "sess-1",
    commandId: "cmd-pre-fail",
    ackStatus: "accepted",
  });
  clock += 30;
  supervisor.notifyUserInputFailed("cmd-pre-fail");
  t.mock.timers.tick(35_000);

  const failedResults = events.filter(
    (entry) => entry.name === "send_result" && entry.properties?.message_id === "cmd-pre-fail",
  );
  assert.equal(failedResults.length, 1);
  assert.equal(failedResults[0]?.properties?.status, "fail");
  assert.equal(failedResults[0]?.properties?.reason_code, "failed");

  // 场景 2：userInput row 已先渲染成功，随后 TurnError 不得覆盖已成功的 send_result
  const renderedSeed = supervisor.recordSendClick({
    sessionId: "sess-1",
    trigger: "button",
    seed: { sendTime: clock, extraDetail: {} },
  });
  clock += 40;
  supervisor.awaitSendRender({
    seed: renderedSeed,
    sessionId: "sess-1",
    commandId: "cmd-rendered-first",
    ackStatus: "accepted",
  });
  clock += 20;
  supervisor.notifyUserInputRendered("cmd-rendered-first");
  supervisor.notifyUserInputFailed("cmd-rendered-first");

  const renderedResults = events.filter(
    (entry) =>
      entry.name === "send_result" && entry.properties?.message_id === "cmd-rendered-first",
  );
  assert.equal(renderedResults.length, 1);
  assert.equal(renderedResults[0]?.properties?.status, "success");
});
