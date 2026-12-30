// P0 共用 Computer Use 执行边界：
// 1) 双主窗口并发（剪贴板租约、CUA 操作轮次跟踪隔离）
// 2) 焦点漂移与突发弹窗拦截（派发前拒发、零误写）
// 3) 助手自点防护（真实编译 Rust lcode-dive PID 在 Broker 派发前拦截）
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createComputerUseRuntime } from "@lcode/lcode-cua";
import { setupComputerUseRuntime } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";
import { createCuaOperationTurnTracker } from "../../services/src/domains/session/agent-host/cuaOperationTurnTracker.ts";
import { createClipboardLease } from "../src/main/windows/cuaClipboard.ts";
import { createDesktopAssistantCoordinator } from "../src/main/desktop-assistant/desktopAssistantCoordinator.ts";

const repoRoot = resolve(import.meta.dirname, "../../..");
const rustBinary = resolve(
  repoRoot,
  "crates/lcode-dive/target/debug",
  process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive",
);

test("two main windows concurrency: clipboard lease and CUA turn tracker isolate owners", () => {
  let clip = { text: "user-copy" };
  const lease = createClipboardLease({
    availableFormats: () => (clip.html ? ["text/plain", "text/html"] : ["text/plain"]),
    readText: () => clip.text,
    readHTML: () => clip.html ?? "",
    write: (next) => {
      clip = next;
    },
    clear: () => {
      clip = { text: "" };
    },
  });
  const hostA = { id: "win-A" };
  const hostB = { id: "win-B" };
  assert.equal(lease.acquire(hostA, "lease-a", { format: "md", text: "**A**" }), true);
  assert.equal(lease.acquire(hostB, "lease-b", { format: "md", text: "**B**" }), false);
  assert.equal(lease.verify(hostB, "lease-b"), false);
  lease.release(hostA, "lease-a");
  assert.equal(clip.text, "user-copy");
  assert.equal(lease.acquire(hostB, "lease-b", { format: "md", text: "**B**" }), true);
  lease.release(hostB, "lease-b");

  const reported = [];
  const tracker = createCuaOperationTurnTracker({
    reporter: { onStateChanged: (event) => reported.push(event) },
  });
  for (const [ws, id] of [
    ["/ws-a", "a"],
    ["/ws-b", "b"],
  ]) {
    tracker.accept(
      { workspacePath: ws },
      {
        eventId: `${id}1`,
        sequenceNumber: 1,
        sessionId: `s-${id}`,
        turnId: `t-${id}`,
        toolCallId: `c-${id}`,
        kind: "tool-scheduled",
        computerUse: true,
      },
    );
    tracker.accept(
      { workspacePath: ws },
      {
        eventId: `${id}2`,
        sequenceNumber: 2,
        sessionId: `s-${id}`,
        turnId: `t-${id}`,
        toolCallId: `c-${id}`,
        kind: "tool-started",
      },
    );
  }
  assert.equal(tracker.hasActiveTurn(), true);
  tracker.clearWorkspaceKey("/ws-a");
  assert.equal(tracker.hasActiveTurn(), true);
  tracker.clearWorkspaceKey("/ws-b");
  assert.equal(tracker.hasActiveTurn(), false);
  assert.equal(reported.filter((e) => e.active === false).length, 2);
});

test("focus drift and unexpected popup block raw input before dispatch and never auto-retry", async () => {
  let stateSeq = 0;
  let focusDrifted = false;
  let modalOpen = false;
  const writes = [];
  const makeTree = () => {
    stateSeq += 1;
    const elements = [
      {
        index: 0,
        parent_index: null,
        depth: 0,
        role: "window",
        name: "Editor",
        visible: true,
        enabled: true,
        stable_id: "w0",
      },
      {
        index: 1,
        parent_index: 0,
        depth: 1,
        role: "text_field",
        name: "Note",
        value: "",
        visible: true,
        enabled: true,
        editable: true,
        focused: !focusDrifted,
        stable_id: "field-1",
      },
      {
        index: 2,
        parent_index: 0,
        depth: 1,
        role: "button",
        name: "Save",
        visible: true,
        enabled: true,
        focused: focusDrifted,
        stable_id: "btn-save",
      },
    ];
    if (modalOpen) {
      elements.push({
        index: 3,
        parent_index: 0,
        depth: 1,
        role: "alertdialog",
        name: "Confirm Delete",
        visible: true,
        enabled: true,
        modal: true,
        popup: true,
        stable_id: "dlg-1",
        bounds: [100, 100, 300, 200],
      });
    }
    return {
      content: [{ type: "text", text: "tree" }],
      structuredContent: {
        state_id: `st-${stateSeq}`,
        app: { pid: 500, name: "Editor" },
        window: { window_id: 9, title: "Editor", focused: true },
        tree_complete: true,
        elements,
      },
    };
  };

  const bridgeSym = Symbol.for("lcode.node-repl.computer-use-bridge");
  const globals = {
    [bridgeSym]: {
      platform: "win32",
      assertAvailable() {},
      async call(method, args) {
        if (method === "get_app_state") return makeTree();
        writes.push({ method, args });
        return {
          content: [{ type: "text", text: "{}" }],
          structuredContent: { action_sent: true, dispatch_status: "sent" },
        };
      },
    },
    nodeRepl: { write() {}, emitStructuredResult() {} },
  };
  const sdk = await setupComputerUseRuntime({ globals });
  const app = await sdk.getApp({ pid: 500, window_id: 9 });
  await app.getAXState();

  focusDrifted = true;
  await assert.rejects(
    app.typeText("hello"),
    (err) => err.code === "STALE_STATE" && err.details?.reason === "focus_changed",
  );
  assert.equal(writes.length, 0);

  focusDrifted = false;
  await app.getAXState();
  modalOpen = true;
  await assert.rejects(
    app.click(2),
    (err) => err.code === "STALE_STATE" && err.details?.reason === "unexpected_overlay",
  );
  assert.equal(writes.length, 0);
});

test(
  "assistant self-click guard blocks live compiled Rust lcode-dive PID before Broker dispatch",
  { skip: !existsSync(rustBinary) },
  async (t) => {
    const coordinator = createDesktopAssistantCoordinator({
      binaryPath: rustBinary,
      hostPort: {
        async submitText() {
          return { status: "accepted" };
        },
        async stopExecution() {
          return { status: "accepted" };
        },
        async takeOverComputerUse() {
          return { status: "accepted" };
        },
        async navigate() {
          return { accepted: true };
        },
        async startDictation() {},
        async pushAudio() {},
        async finishDictation() {},
        async cancelDictation() {},
      },
    });
    t.after(() => coordinator.dispose());

    await coordinator.bindAndEnsureStarted({
      ownerWindowId: 1,
      ownerHostId: "host-1",
      workspacePath: "/local/ws",
      clientMode: "desktop-continuous",
      sessionId: "sess-1",
      workspaceDisplayName: "WS",
      sessionDisplayName: "S1",
      modeCapabilities: { ask: true, look: false, act: false },
    });
    const assistantPid = coordinator.getActiveAssistantPid();
    assert.ok(assistantPid && assistantPid > 0);

    const brokerCalls = [];
    const runtime = createComputerUseRuntime({
      brokerSocketPath: "\\\\.\\pipe\\unused",
      brokerCapability: "cap",
      brokerGeneration: 0,
      assistantPid,
      callBrokerMethod: async (req) => {
        brokerCalls.push(req);
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    t.after(() => runtime.dispose());

    const selfClick = await runtime.execute({
      toolName: "left_click",
      arguments: {
        app_ref: { pid: assistantPid, window_id: 1 },
        target: { type: "element", index: 0 },
      },
      context: {
        runtimeScope: "main",
        workspaceKey: "/local/ws",
        sessionId: "sess-1",
        clientMode: "desktop-continuous",
        deliveryKind: "desktop-continuous",
      },
    });
    assert.equal(selfClick.isError, true);
    assert.equal(JSON.parse(selfClick.content[0].text).code, "permission_denied");
    assert.equal(brokerCalls.length, 0);
  },
);
