import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { mintBrokerSocketPath } from "./broker.js";
import { createOverlayEmitter } from "./overlay-emitter.js";
import { createBrokerComputerUseRuntime } from "./runtime.js";

const context = {
  workspaceKey: "local",
  sessionId: "main",
  runtimeScope: "main",
  clientMode: "desktop-continuous",
  deliveryKind: "desktop-continuous",
};
const ok = { content: [{ type: "text", text: "ok" }] };
const click = () => ({
  context,
  toolName: "left_click",
  arguments: { target: { type: "element", index: 7 }, app_ref: { pid: 42, window_id: 13 } },
});
function fixture(t, guardPointerAction, callBrokerMethod = async () => ok) {
  const feedback = [];
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "test-socket",
    brokerCapability: "test-authority",
    brokerGeneration: 0,
    nativeV2Client: { guardPointerAction, async dispose() {} },
    onVisualAction: (action) => feedback.push(action.toolName),
    callBrokerMethod,
  });
  t.after(() => runtime.dispose());
  return { runtime, feedback };
}

test("visual feedback requires successful dispatch and a local desktop context", async (t) => {
  let admitted = false;
  let confirmed = false;
  const { runtime, feedback } = fixture(
    t,
    async (_, args, point, send) => {
      return admitted ? { result: await send() } : { yieldedToHuman: true };
    },
    async () => (confirmed ? ok : { ...ok, isError: true }),
  );
  assert.equal((await runtime.execute(click())).isError, true);
  admitted = true;
  assert.equal((await runtime.execute(click())).isError, true);
  confirmed = true;
  for (const other of [
    { remoteSessionId: "ssh" },
    { clientMode: "web-remote-replayable" },
    { deliveryKind: "web-remote-replayable" },
  ]) {
    const request = { ...click(), context: { ...context, ...other } };
    await runtime.execute(request);
    assert.equal((await runtime.execute({ ...request, toolName: "clear_overlay" })).isError, true);
  }
  assert.deepEqual(feedback, []);
  await runtime.execute(click());
  assert.deepEqual(feedback, ["left_click"]);
});

for (const stop of ["stop_computer_control", "closeSession", "dispose"]) {
  test(stop + " cancels a lease pending before dispatch", async (t) => {
    const ready = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let clicks = 0;
    const { runtime, feedback } = fixture(
      t,
      async (tool, args, point, send) => {
        if (tool === "left_click") {
          ready.resolve();
          await resume.promise;
        }
        return { result: await send() };
      },
      async (req) => {
        if (req.params.method === "left_click") clicks++;
        return ok;
      },
    );
    const pending = runtime.execute(click());
    await ready.promise;
    if (stop === "stop_computer_control") await runtime.execute({ toolName: stop, context });
    else await runtime[stop](context);
    resume.resolve();
    assert.equal((await pending).isError, true);
    assert.equal(clicks, 0);
    assert.deepEqual(feedback, []);
  });
}

test("an explicit negative or uncertain dispatch never emits visual success", async (t) => {
  for (const result of [
    { ...ok, action_sent: false },
    { ...ok, dispatch_status: "possibly_sent" },
    { ...ok, structuredContent: { action_sent: false } },
    { ...ok, structuredContent: { action_sent: true, dispatch_status: "not_sent" } },
  ]) {
    const { runtime, feedback } = fixture(
      t,
      async (_, args, point, send) => ({
        result: await send(),
      }),
      async () => result,
    );
    await runtime.execute(click());
    assert.deepEqual(feedback, []);
  }
});

test("a busy pointer lease reports no dispatch without pretending the user took over", async (t) => {
  const points = [];
  let attempts = 0;
  const { runtime, feedback } = fixture(
    t,
    async (_, args, point, send) => {
      points.push(point);
      if (points.length > 1) return { result: await send() };
      return { reason: "pointer_lease_busy", yieldedToHuman: false, dispatched: false };
    },
    async ({ params }) => {
      if (params.method === "get_app_state") {
        return {
          ...ok,
          structuredContent: {
            app: { pid: 42 },
            window: { window_id: 13, bounds: [0, 0, 800, 600] },
            elements: [{ index: 7, bounds: [50, 100, 40, 40] }],
          },
        };
      }
      attempts++;
      return ok;
    },
  );
  await runtime.execute({
    context,
    toolName: "get_app_state",
    arguments: { app_ref: click().arguments.app_ref },
  });
  const result = await runtime.execute(click());
  assert.equal(result.isError, true);
  const error = JSON.parse(result.content[0].text);
  assert.equal(error.code, "controller_busy");
  assert.equal(error.details.reason, "pointer_lease_busy");
  assert.match(error.message, /busy/i);
  assert.doesNotMatch(error.message, /paused_by_user|manual input/i);
  assert.equal(error.action_sent, false);
  assert.equal(error.dispatch_status, "not_sent");
  assert.equal(error.retryable, false);
  assert.deepEqual(points, [[70, 120]]);
  assert.equal(attempts, 0);
  assert.deepEqual(feedback, []);
  // 仅新的显式请求允许派发，且已有观察不能被忙状态误触发的让权清空。
  await runtime.execute(click());
  assert.deepEqual(points[1], [70, 120]);
  assert.equal(attempts, 1);
  assert.deepEqual(feedback, ["left_click"]);
});

test("manual takeover aborts the in-flight broker and never reports not_sent or repeats", async (t) => {
  const takeover = new AbortController();
  let calls = 0;
  let signal;
  const { runtime, feedback } = fixture(
    t,
    async (_, args, point, send) => {
      const pending = send(takeover.signal);
      takeover.abort();
      return { yieldedToHuman: true, result: await pending };
    },
    async (req) => {
      calls++;
      signal = req.signal;
      return ok;
    },
  );
  const result = await runtime.execute(click());
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
  assert.deepEqual(feedback, []);
  assert.equal(JSON.parse(result.content[0].text).dispatch_status, "possibly_sent");
});

test("leased click freezes the requested target before waiting", async (t) => {
  let sentIndex;
  const { runtime } = fixture(
    t,
    async (_, args, point, send) => {
      await Promise.resolve();
      return { result: await send() };
    },
    async (req) => {
      sentIndex = req.params.input.target.index;
      return ok;
    },
  );
  const request = click();
  const pending = runtime.execute(request);
  request.arguments.target.index = 9;
  await pending;
  assert.equal(sentIndex, 7);
});

test("overlay resolves the actual frame across silent rebinds and drops stale/sensitive targets", () => {
  const overlay = createOverlayEmitter();
  const state = {
    frame_id: "f",
    app: { pid: 42 },
    window: { window_id: 13, bounds: [-1000, 50, 800, 600] },
    elements: [{ index: 7, bounds: [-500, 100, 40, 40] }],
  };
  const raster = { image_ref: { frame_id: "f", width: 400, height: 300 } };
  overlay.recordObservation(context, {
    structuredContent: state,
    content: [{ type: "text", text: JSON.stringify(raster) }],
  });
  overlay.recordObservation(context, { structuredContent: state });
  const target = { type: "coordinate", frame_id: "f", x: 123, y: 20 };
  const args = click().arguments;
  const point = (input, ref = args) => overlay.resolveScreenPoint(context, input, ref);
  assert.deepEqual(point(target), [-754, 90]);
  assert.deepEqual(point([123, 20]), [-754, 90]);
  assert.deepEqual(point(7), [-480, 120]);
  assert.deepEqual(
    overlay.prepareFeedback("left_click_drag", { ...args, from_target: 7, to: [123, 20] }, context)
      .point,
    [-754, 90],
  );
  assert.deepEqual(point(args.target), [-480, 120]);
  assert.equal(overlay.resolveScreenPoint({ ...context, turnId: "new" }, args.target, args), null);
  assert.equal(point({ ...target, frame_id: "old" }), null);
  assert.equal(point(args.target, { app_ref: { pid: 43 } }), null);
  overlay.recordObservation(context, {
    structuredContent: { ...state, elements: [{ ...state.elements[0], sensitive: true }] },
  });
  assert.equal(point(args.target), null);
  overlay.recordObservation(context, {
    structuredContent: {
      ...state,
      window: { window_id: 14, bounds: state.window.bounds },
      elements: [],
    },
  });
  assert.equal(point(target), null);
  assert.equal(point(args.target), null);
});

test("drag never substitutes raw pixels for an unresolved screenshot target", () => {
  const overlay = createOverlayEmitter();
  overlay.recordObservation(context, {
    structuredContent: {
      window: { bounds: [-1000, 50, 800, 600] },
      elements: [{ index: 7, bounds: [-500, 100, 40, 40] }],
    },
  });
  const drag = { from_target: 7, to: [123, 20] };
  assert.equal(overlay.prepareFeedback("left_click_drag", drag, context).point, null);
  assert.equal(
    overlay.prepareFeedback("drag", { ...drag, from_target: 8, from: [123, 50], to: 7 }, context)
      .point,
    null,
  );
});

test(
  "confirmed control edits use current geometry without exposing text or simulating clicks",
  { timeout: 5000 },
  async (t) => {
    const overlaySocketPath = mintBrokerSocketPath();
    const frames = [];
    const done = Promise.withResolvers();
    const server = createServer((socket) => {
      let raw = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        raw += chunk;
        if (!raw.endsWith("\n")) return;
        const frame = JSON.parse(raw);
        assert.equal(frame.workspaceKey, "workspace");
        assert.equal(frame.turnId, "current");
        frames.push(frame.events);
        if (frame.events[0].kind === "clear") done.resolve();
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(overlaySocketPath, resolve);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const visual = [];
    const state = (x) => ({
      app: { pid: 42 },
      window: { window_id: 13, bounds: [0, 0, 800, 600] },
      elements: [
        { index: 7, bounds: [x, 100, 40, 40], name: "private" },
        { index: 8, bounds: [100, 50, 20, 20], sensitive: true },
      ],
    });
    const runtime = createBrokerComputerUseRuntime({
      brokerSocketPath: "test-socket",
      brokerCapability: "test-authority",
      brokerGeneration: 0,
      overlaySocketPath,
      overlayToken: "test-token",
      nativeV2Client: {
        guardPointerAction: () => assert.fail("semantic actions do not use the pointer lease"),
        async dispose() {},
      },
      onVisualAction: (entry) => visual.push(entry),
      async callBrokerMethod({ params }) {
        if (params.method === "get_app_state") return { ...ok, structuredContent: state(40) };
        if (params.method === "perform_action")
          return { ...ok, structuredContent: { action_sent: true, state: state(120) } };
        if (params.input.text === "private-uncertain")
          return {
            ...ok,
            structuredContent: {
              action_sent: true,
              dispatch_status: "possibly_sent",
              state: state(320),
            },
          };
        if (params.input.text === "private-unconfirmed")
          return { ...ok, structuredContent: { action_sent: false } };
        return { ...ok, structuredContent: { action_sent: true } };
      },
    });
    t.after(() => runtime.dispose());
    const send = (toolName, args) =>
      runtime.execute({
        context: { ...context, workspaceIdentity: "workspace", turnId: "current" },
        toolName,
        arguments: args,
      });
    const args = click().arguments;
    await send("get_app_state", { app_ref: args.app_ref });
    await send("perform_action", { ...args, action: "private" });
    await send("type", { ...args, text: "private-unconfirmed" });
    await send("type", { ...args, text: "private-uncertain" });
    await send("type", { ...args, text: "private", target: 8 });
    await send("type", { text: "private" });
    await send("type", { ...args, text: "private" });
    await send("set_value", { ...args, value: "private" });
    await send("select_text", args);
    await send("stop_computer_control", {});
    await done.promise;
    assert.deepEqual(
      frames.map(([e]) => [e.kind, e.x, e.y, e.label]),
      [
        ["cursorMove", 60, 120, "操作控件"],
        ["cursorMove", 140, 120, "输入文字"],
        ["cursorMove", 140, 120, "设置值"],
        ["cursorMove", 140, 120, "选择文字"],
        ["clear", undefined, undefined, undefined],
      ],
    );
    assert.ok(!frames.flat().some((event) => event.kind === "clickRipple"));
    assert.ok(!JSON.stringify({ frames, visual }).includes("private"));
  },
);

test("lease faults never replay a dispatched action or hide its status", async (t) => {
  for (const dispatched of [false, true]) {
    let attempts = 0;
    const { runtime, feedback } = fixture(
      t,
      async (_, args, point, send) => {
        if (dispatched) await send();
        throw new Error("lease helper unavailable");
      },
      async () => {
        attempts++;
        return ok;
      },
    );
    const result = await runtime.execute(click());
    assert.equal(result.isError, true);
    assert.equal(
      JSON.parse(result.content[0].text).dispatch_status,
      dispatched ? "possibly_sent" : "not_sent",
    );
    assert.equal(attempts, Number(dispatched));
    assert.deepEqual(feedback, []);
  }
});
