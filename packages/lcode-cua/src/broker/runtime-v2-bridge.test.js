import assert from "node:assert/strict";
import test from "node:test";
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
