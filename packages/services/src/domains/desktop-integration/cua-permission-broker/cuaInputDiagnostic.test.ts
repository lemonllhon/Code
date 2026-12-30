import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { hostCuaDesktopRequestSchema, cuaDesktopCommandSchema } from "@lcode/shared";
import { runInputDiagnostic } from "./cuaInputTestBridge.js";
import type { ComputerUseRuntime } from "@lcode/lcode-cua";
import { verifyIsolatedInput } from "./cuaInputDiagnostic.js";

function fixture() {
  const calls: string[] = [];
  const steps: string[] = [];
  const controller = new AbortController();
  const win = { title: "LCode-test", window_id: 51 };
  const replies: Record<string, unknown> = {
    list_windows: [win],
    get_app_state: {
      app: { pid: 44 },
      window: win,
      elements: [{ name: win.title, editable: true, index: 2 }],
    },
    stop_computer_control: { stopped: true },
  };
  const held = Promise.withResolvers<unknown>();
  const runtime: ComputerUseRuntime = {
    async execute(input) {
      assert.equal(input.context.requireForeground, true);
      assert.equal(input.context.workspaceKey, "workspace-id");
      calls.push(input.toolName);
      if (input.toolName === "paste")
        assert.deepEqual((input.arguments as { target: unknown }).target, {
          type: "element",
          index: 2,
        });
      if (input.toolName === "key") return held.promise;
      if (input.toolName === "stop_computer_control")
        held.resolve(
          replies.key ?? {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code: "controller_busy",
                  dispatch_status: "possibly_sent",
                  retryable: false,
                }),
              },
            ],
          },
        );
      return { content: [], structuredContent: replies[input.toolName] ?? { action_sent: true } };
    },
    async closeSession() {
      calls.push("close");
    },
    async dispose() {
      calls.push("dispose");
    },
  };
  let failedStep = "";
  const session = {
    title: win.title,
    signal: controller.signal,
    async check(step: string) {
      steps.push(step);
      if (step === "down") await Promise.resolve();
      return step !== failedStep;
    },
  };
  const run = () =>
    verifyIsolatedInput({
      runtime,
      session,
      pid: 44,
      workspacePath: "/local",
      workspaceIdentity: "workspace-id",
      isCurrent: () => !controller.signal.aborted,
    });
  return {
    run,
    steps,
    calls,
    controller,
    runtime,
    replies,
    win,
    fail: (name: string) => {
      failedStep = name;
    },
  };
}

test("test window needs explicit Main confirmation and separate clipboard consent", async () => {
  for (const [allow, rich] of [
    [false, false],
    [true, false],
    [true, true],
  ] as const) {
    const f = fixture();
    const port = Object.assign(new EventEmitter(), {
      postMessage(raw: unknown) {
        const { command, requestId } = hostCuaDesktopRequestSchema.parse(raw);
        assert.equal(command.kind, "input-test");
        assert.equal(cuaDesktopCommandSchema.safeParse(command).success, false);
        f.win.title = "LCode-" + command.testId;
        f.replies.get_app_state = {
          app: { pid: 44 },
          window: f.win,
          elements: [{ editable: true, name: f.win.title, index: 2 }],
        };
        if (command.step !== "close")
          port.emit("message", {
            data: {
              type: "cua-desktop-result",
              requestId,
              ok: allow,
              pasteAllowed: rich,
            },
          });
      },
    });
    const events: string[] = [];
    const result = await runInputDiagnostic(
      {
        port,
        controller: f.controller,
        locale: "zh-CN",
        paste: {
          async publishLifecycle(e) {
            events.push(e.kind);
          },
        },
      },
      {
        pid: 44,
        workspacePath: "/local",
        workspaceIdentity: "workspace-id",
        isCurrent: () => true,
      },
      () => f.runtime,
    );
    assert.equal(result.ok, allow);
    assert.equal(f.calls.includes("left_click"), allow);
    assert.equal(f.calls.includes("paste"), rich);
    assert.deepEqual(events, rich ? ["turn-started", "session-closed"] : []);
    assert.equal(port.listenerCount("message"), 0);
  }
});

test("Main blur aborts only its isolated session and does not dispatch text", async () => {
  const f = fixture();
  const port = Object.assign(new EventEmitter(), {
    postMessage(raw: unknown) {
      const { command, requestId } = hostCuaDesktopRequestSchema.parse(raw);
      assert.equal(command.kind, "input-test");
      f.win.title = "LCode-" + command.testId;
      f.replies.get_app_state = {
        app: { pid: 44 },
        window: f.win,
        elements: [{ editable: true, name: f.win.title, index: 2 }],
      };
      if (command.step === "pointer")
        port.emit("message", {
          data: { type: "cua-desktop-result", requestId: command.testId, ok: false },
        });
      else if (command.step !== "close")
        port.emit("message", { data: { type: "cua-desktop-result", requestId, ok: true } });
    },
  });
  const result = await runInputDiagnostic(
    { port, controller: f.controller, locale: "en-US" },
    { pid: 44, workspacePath: "/local", workspaceIdentity: "workspace-id", isCurrent: () => true },
    () => f.runtime,
  );
  assert.ok(!result.ok && result.reason === "input-cancelled");
  assert.ok(!f.calls.includes("type"));
  assert.equal(f.calls.filter((c) => c === "stop_computer_control").length, 1);
  assert.equal(port.listenerCount("message"), 0);
});

test("input test sends to a single window and requires both physical events and interrupt receipt", async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.ok, true);
  assert.deepEqual(result.input, {
    pointer: "passed",
    text: "passed",
    keyboard: "passed",
    interrupt: "passed",
  });
  assert.deepEqual(f.calls, [
    "list_windows",
    "get_app_state",
    "left_click",
    "type",
    "key",
    "stop_computer_control",
    "close",
    "dispose",
  ]);
  assert.ok(f.steps.includes("up"));
});

test("input test rejects duplicate, replaced or missing window identities before any native input", async () => {
  for (const windows of [
    [
      { title: "LCode-test", window_id: 51 },
      { title: "LCode-test", window_id: 52 },
    ],
    [{ title: "LCode-test", window_id: null }],
    [{ title: "LCode-test", window_id: 11 }],
  ]) {
    const f = fixture();
    f.replies.list_windows = windows;
    assert.equal((await f.run()).ok, false);
    assert.ok(!f.calls.includes("left_click"));
    assert.ok(f.calls.includes("dispose"));
  }
});

test("no text on lost focus or unobserved click, no dispatched actions for a stale session", async () => {
  for (const step of ["pointer", "ready"]) {
    const f = fixture();
    f.fail(step);
    assert.equal((await f.run()).ok, false);
    assert.ok(!f.calls.includes("type"));
    if (step === "ready") assert.ok(!f.calls.includes("left_click"));
  }
  const f = fixture();
  f.controller.abort();
  assert.equal((await f.run()).ok, false);
  assert.ok(!f.calls.includes("left_click"));
});

test("input test never reports a release or interrupt it could not confirm", async () => {
  for (const failed of ["up", "interrupt", "unknown-key-error"]) {
    const f = fixture();
    if (failed === "up") f.fail("up");
    else if (failed === "interrupt") f.replies.stop_computer_control = { stopped: false };
    else f.replies.key = { isError: true, content: [] };
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.input?.interrupt, "failed");
    if (failed !== "unknown-key-error")
      assert.ok(!result.ok && result.reason === "release-unconfirmed");
    assert.equal(f.calls.filter((c) => c === "stop_computer_control").length, 1);
  }
});
