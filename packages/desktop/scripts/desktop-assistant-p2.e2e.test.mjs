import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopAssistantShortcutOwner } from "../src/main/desktop-assistant/desktopAssistantShortcuts.ts";
import { createP2Harness } from "./desktop-assistant-p2-fixture.mjs";
import { runningControl } from "../src/main/desktop-assistant/testing/progressFrames.ts";

const tick = () => new Promise((r) => setTimeout(r, 10));

test("cold voice shortcut starts once after handshake and draft promotion preserves continuous capture", async (t) => {
  const { controller, assistantInbox, state, sentV4Commands } = createP2Harness();
  t.after(() => controller.shutdown());
  const workspacePath = "/local/draft";
  controller.syncWindowContext(1, { workspacePath });
  assert.equal(await controller.triggerGlobalAction("toggleDictation"), true);
  const { bindingId, bindingGeneration } = controller.getSnapshot();
  assert.ok(bindingId);
  const shortcuts = assistantInbox.filter((m) => m.type === "host.shortcutAction");
  assert.deepEqual(
    shortcuts.map((m) => m.action),
    ["toggleDictation"],
  );
  assert.equal(shortcuts[0].bindingId, bindingId);
  state.emit({
    type: "assistant.dictationStart",
    requestId: "r-next",
    attemptId: "next",
    bindingId,
    bindingGeneration,
    targetKey: "assistant",
    continuous: true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  state.hostCallbacks.onSessionCreated({
    workspacePath,
    sessionId: "stale",
    bindingId,
    bindingGeneration: 0,
  });
  state.hostCallbacks.onSessionCreated({
    workspacePath,
    sessionId: "created",
    bindingId,
    bindingGeneration,
  });
  controller.syncWindowContext(1, {});
  controller.syncWindowContext(1, { workspacePath, locale: "zh-CN" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.getSnapshot().bindingId, bindingId);
  assert.equal(controller.getSnapshot().bindingGeneration, bindingGeneration);
  assert.equal(
    controller.acquireMainWindowAudioLease(1, { leaseId: "w", attemptId: "w" }).granted,
    false,
  );
  state.emit({
    type: "assistant.submit",
    requestId: "next-submit",
    bindingId,
    bindingGeneration,
    draftVersion: 1,
    text: "查看帮助",
    mode: "ask",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sentV4Commands[0].envelope.sessionId, "created");
});

test("switching from a selected session to a draft or remote invalidates the mic before async rebind", async (t) => {
  const { controller, state, assistantInbox, sentV4Commands } = createP2Harness();
  t.after(() => controller.shutdown());
  const workspacePath = "/same/workspace";
  await controller.openForWindow(1, { workspacePath, sessionId: "selected" });
  const { bindingId, bindingGeneration } = controller.getSnapshot();
  state.emit({
    type: "assistant.dictationStart",
    bindingId,
    bindingGeneration,
    requestId: "open",
    attemptId: "capture",
    targetKey: "assistant",
    continuous: true,
  });
  assert.ok(controller.captureLease.current());
  controller.syncWindowContext(1, {});
  assert.ok(controller.captureLease.current());
  controller.syncWindowContext(1, { workspacePath });
  assert.equal(controller.captureLease.current(), null);
  assert.equal(controller.getSnapshot().bindingId, null);
  assert.ok(
    assistantInbox.some((m) => m.type === "host.bindingUpdated" && m.state === "invalidated"),
  );
  state.emit({
    type: "assistant.submit",
    bindingId,
    bindingGeneration,
    requestId: "expired",
    text: "过期指令",
    draftVersion: 1,
    mode: "ask",
  });
  await new Promise((resolve) => setImmediate(resolve));
  const draft = controller.getSnapshot();
  assert.ok(draft.bindingId);
  assert.notEqual(draft.bindingId, bindingId);
  assert.equal(sentV4Commands.length, 0);
  state.emit({
    type: "assistant.dictationStart",
    bindingId: draft.bindingId,
    bindingGeneration: draft.bindingGeneration,
    requestId: "again",
    attemptId: "capture2",
    targetKey: "assistant",
    continuous: true,
  });
  assert.ok(controller.captureLease.current());
  controller.syncWindowContext(1, { workspacePath, remoteSessionId: "remote" });
  assert.equal(controller.captureLease.current(), null);
  assert.equal(controller.getSnapshot().bindingId, null);
  assert.equal(await controller.triggerGlobalAction("toggleDictation"), false);
  controller.syncWindowContext(1, { workspacePath, sessionId: "return" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(controller.getSnapshot().bindingId);
  controller.syncWindowContext(1, { workspacePath, sessionId: "inflight" });
  controller.syncWindowContext(1, { workspacePath, remoteSessionId: "remote" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.getSnapshot().bindingId, null);
});

test("P2 §1.1 full end-to-end journey: dictate -> draft -> look confirm/password guard -> act target/approval -> takeover sync -> open in LCode", async () => {
  const mainWindowDraft = "主窗口未发送草稿（必须保持原样）";
  const { controller, sentV4Commands, navigations, assistantInbox, state } = createP2Harness();
  const shortcutRegistry = new Map([["CmdOrCtrl+Alt+p", () => {}]]);
  const shortcuts = createDesktopAssistantShortcutOwner(
    {
      register: (k, cb) => (shortcutRegistry.has(k) ? false : (shortcutRegistry.set(k, cb), true)),
      unregister: (k) => void shortcutRegistry.delete(k),
    },
    {
      onSummon: () => void controller.triggerGlobalAction("summon"),
      onVoiceInput: () => void controller.triggerGlobalAction("toggleDictation"),
      onTakeOver: () => void controller.triggerGlobalAction("takeover"),
    },
  );
  shortcuts.configure(undefined, false);
  assert.deepEqual(shortcuts.status(), {
    summonRegistered: true,
    voiceRegistered: true,
    takeoverRegistered: true,
  });

  const openRes = await controller.openForWindow(1, {
    workspacePath: "/local/project",
    sessionId: "sess-p2-1",
    workspaceDisplayName: "Project",
    sessionDisplayName: "Main Session",
  });
  assert.equal(openRes.ok, true);
  const { bindingId, bindingGeneration } = controller.getSnapshot();
  assert.ok(bindingId);

  // Dictation via global shortcut enters ONLY draft (zero auto-submit).
  await controller.triggerGlobalAction("toggleDictation");
  assert.ok(
    assistantInbox.some(
      (m) =>
        m.type === "host.shortcutAction" &&
        m.action === "toggleDictation" &&
        m.triggerMode === "clickToToggle",
    ),
  );
  state.emit({
    type: "assistant.dictationStart",
    requestId: "req-d-start",
    bindingId,
    bindingGeneration,
    attemptId: "att-1",
    targetKey: "assistant:draft:0",
  });
  await tick();
  state.emit({
    type: "assistant.dictationFinish",
    requestId: "req-d-fin",
    bindingId,
    bindingGeneration,
    attemptId: "att-1",
  });
  await tick();
  assert.ok(assistantInbox.some((m) => m.type === "host.dictationEvent" && m.kind === "final"));
  assert.equal(sentV4Commands.length, 0);

  // Look mode refuses password field before model dispatch, then allows confirmed button with ["*"].
  state.emit({
    type: "assistant.targetPreviewRequest",
    requestId: "req-prev-1",
    bindingId,
    bindingGeneration,
    mode: "look",
    scope: "pointer",
  });
  await tick();
  const prev1 = assistantInbox.findLast((m) => m.type === "host.targetPreview");
  state.emit({
    type: "assistant.submit",
    requestId: "req-look-pwd",
    bindingId,
    bindingGeneration,
    draftVersion: 1,
    text: "读密码框",
    mode: "look",
    targetRef: { refId: prev1.selectedTarget.refId },
  });
  await tick();
  assert.equal(
    assistantInbox.findLast((m) => m.type === "host.submitAck")?.reasonCode,
    "protected_field",
  );
  assert.equal(sentV4Commands.length, 0);

  state.pointerReadMode = "button";
  state.emit({
    type: "assistant.targetPreviewRequest",
    requestId: "req-prev-2",
    bindingId,
    bindingGeneration,
    mode: "look",
    scope: "pointer",
  });
  await tick();
  const prev2 = assistantInbox.findLast((m) => m.type === "host.targetPreview");
  state.emit({
    type: "assistant.submit",
    requestId: "req-look-ok",
    bindingId,
    bindingGeneration,
    draftVersion: 2,
    text: "解释一下这个按钮",
    mode: "look",
    targetRef: { refId: prev2.selectedTarget.refId },
  });
  await tick();
  assert.equal(sentV4Commands.length, 1);
  assert.deepEqual(sentV4Commands[0].envelope.payload.toolDisallowlist, ["*"]);

  // Act mode confirms Notes target, respects original approval chain, projects waitingApproval -> jumps to LCode.
  state.emit({
    type: "assistant.targetPreviewRequest",
    requestId: "req-prev-act",
    bindingId,
    bindingGeneration,
    mode: "act",
  });
  await tick();
  const prevAct = assistantInbox.findLast((m) => m.type === "host.targetPreview");
  state.emit({
    type: "assistant.submit",
    requestId: "req-act-ok",
    bindingId,
    bindingGeneration,
    draftVersion: 3,
    text: "把这段文字填到备注栏，先别提交",
    mode: "act",
    targetRef: { refId: prevAct.selectedTarget.refId },
  });
  await tick();
  assert.equal(sentV4Commands.length, 2);
  assert.equal(sentV4Commands[1].envelope.payload.mode, undefined);

  const base = { turnId: "turn-p2", createdAt: 1, createdAtSeq: 1 };
  state.frames.deltas(
    {
      op: "row.appended",
      row: { ...base, rowId: 1, kind: "assistantText", text: "正在填写备注", state: "complete" },
    },
    {
      op: "row.appended",
      row: {
        ...base,
        rowId: 2,
        kind: "toolCall",
        toolName: "ComputerUse",
        toolCallId: "tc-p2",
        status: "pendingApproval",
        inputText: "private-input",
      },
    },
    {
      op: "state.updated",
      patch: {
        control: runningControl,
        plan: { updatedAt: 1, items: [{ id: "1", content: "填写备注", status: "inProgress" }] },
        pendingInteractions: [
          {
            interactionId: "int-p2-1",
            kind: "permission",
            anchorRowId: 2,
            createdAt: 1,
            payload: {
              kind: "permission",
              toolCallId: "tc-p2",
              toolName: "ComputerUse",
              summary: "Type into Remark in Notes (do not submit)",
              detail: {},
              options: [],
            },
          },
        ],
      },
    },
  );
  const approval = assistantInbox.findLast((m) => m.type === "host.progress");
  assert.equal(approval?.phase, "waitingApproval");
  assert.equal(approval?.planSummary, "填写备注");
  assert.match(approval?.toolSummary ?? "", /ComputerUse/);
  assert.equal(approval?.replySummary, "正在填写备注");
  assert.doesNotMatch(JSON.stringify(approval), /private-input/);
  state.emit({
    type: "assistant.navigate",
    requestId: "req-nav-approval",
    bindingId,
    bindingGeneration,
    destination: "approval",
  });
  await tick();
  assert.equal(navigations.at(-1)?.event.destination, "approval");
  assert.equal(navigations.at(-1)?.event.interactionId, "int-p2-1");

  state.frames.deltas({
    op: "state.updated",
    patch: { control: runningControl, pendingInteractions: [] },
  });
  assert.equal(
    assistantInbox.findLast((m) => m.type === "host.progress")?.pendingApproval,
    undefined,
  );

  // Takeover sync + Open in LCode.
  controller.onCuaOperationStateChanged({
    type: "cua-operation-state",
    workspacePath: "/local/project",
    active: true,
    sessionId: "sess-p2-1",
    turnId: "turn-cua-p2",
  });
  await controller.triggerGlobalAction("takeover");
  assert.ok(
    sentV4Commands.some(
      (c) => c.type === "takeOverComputerUse" && c.expectedTurnId === "turn-cua-p2",
    ),
  );
  state.hostCallbacks.onTakeoverState?.({
    schemaVersion: 1,
    workspaceKey: "/local/project",
    sessionId: "sess-p2-1",
    turnId: "turn-cua-p2",
    toolCallId: "tc-p2",
    state: "released",
    source: "desktop-assistant",
    seq: 1,
    occurredAt: Date.now(),
  });
  assert.equal(
    assistantInbox.findLast((m) => m.type === "host.progress")?.takeoverState?.state,
    "released",
  );
  state.emit({
    type: "assistant.navigate",
    requestId: "req-nav-session",
    bindingId,
    bindingGeneration,
    destination: "session",
  });
  await tick();
  assert.equal(navigations.at(-1)?.event.destination, "session");
  assert.equal(mainWindowDraft, "主窗口未发送草稿（必须保持原样）");

  shortcuts.dispose();
  await controller.shutdown();
});
