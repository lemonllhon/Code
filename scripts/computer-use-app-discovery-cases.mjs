import assert from "node:assert/strict";
import test from "node:test";
import { setupComputerUseRuntime } from "../apps/lcode-cli/packages/lcode-cua-plugin/scripts/computer-use-client.mjs";

test("computer-use discovery can recover inside the cell without projecting a second error", async () => {
  const projected = [];
  const calls = [];
  const globals = {
    nodeRepl: { emitStructuredResult: (result) => projected.push(result) },
    [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
      async call(method, input) {
        calls.push({ method, input });
        if (method === "list_apps") {
          return { content: [{ type: "text", text: '[{"pid":42,"name":"Example"}]' }] };
        }
        if (input.app_ref?.pid === 42) {
          return { content: [{ type: "text", text: '[{"window_id":7}]' }] };
        }
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: input.app_ref ? "app_not_found" : "invalid_request",
                message: "Run list_apps({}) and use the current app_ref: { pid }.",
                action_sent: false,
                dispatch_status: "not_sent",
                retryable: false,
              }),
            },
          ],
        };
      },
    },
  };
  const computerUse = await setupComputerUseRuntime({ globals });
  const { list_windows, list_apps } = computerUse.computer;
  for (const [args, code] of [
    [{}, "INVALID_APP"],
    [{ app_ref: { pid: 17 } }, "APP_NOT_FOUND"],
  ]) {
    await assert.rejects(list_windows(args), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.actionSent, false);
      assert.equal(error.dispatchStatus, "not_sent");
      assert.equal(error.retry, "never");
      return true;
    });
  }
  const [app] = await list_apps({});
  assert.deepEqual(await list_windows({ app_ref: { pid: app.pid } }), [{ window_id: 7 }]);
  assert.deepEqual(projected, []);
  assert.equal(calls.length, 4);
});

test("computer-use does not try another app reference when dispatch may have occurred", async () => {
  const calls = [];
  const projected = [];
  const result = {
    isError: true,
    structuredContent: {
      code: "app_not_found",
      action_sent: true,
      dispatch_status: "possibly_sent",
      retryable: false,
    },
    content: [{ type: "text", text: "Target lookup ended with an uncertain dispatch" }],
  };
  const computerUse = await setupComputerUseRuntime({
    globals: {
      nodeRepl: { emitStructuredResult: (value) => projected.push(value) },
      [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
        async call(method, input) {
          calls.push({ method, input });
          return result;
        },
      },
    },
  });
  await assert.rejects(computerUse.getApp("Example"), {
    code: "APP_NOT_FOUND",
    actionSent: true,
    dispatchStatus: "possibly_sent",
    retry: "reobserve",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(projected, [result]);
});

test("a custom window binds silently and obtains its first raster only on explicit observation", async () => {
  const windowRef = { pid: 42, window_id: 7 };
  const projected = [];
  const calls = [];
  const globals = {
    nodeRepl: { emitStructuredResult: (value) => projected.push(value) },
    [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
      async call(method, input) {
        calls.push({ method, input });
        if (!input.include_screenshot) {
          return {
            isError: true,
            structuredContent: {
              code: "element_unavailable",
              action_sent: false,
              dispatch_status: "not_sent",
              details: { reason: "accessibility_tree_unavailable", app_ref: windowRef },
            },
            content: [{ type: "text", text: "tree unavailable" }],
          };
        }
        return {
          structuredContent: {
            state_id: "custom-state",
            app: { pid: 42 },
            window: { window_id: 7 },
            elements: [],
            text: "custom surface",
            tree_unavailable_reason: "accessibility_tree_unavailable",
          },
          content: [{ type: "image", data: "cG5n", mimeType: "image/png" }],
        };
      },
    },
  };
  const sdk = await setupComputerUseRuntime({ globals });
  const app = await sdk.getApp("Custom");
  assert.equal(calls.length, 1);
  assert.deepEqual(projected, []);
  await assert.rejects(app.click(0));
  assert.equal(calls.length, 1);
  assert.deepEqual(await app.getScreenshot(), Uint8Array.from(Buffer.from("png")));
  assert.deepEqual(calls.at(-1).input.app_ref, windowRef);
  await assert.rejects(sdk.getApp({ pid: 42, window_id: 8 }), { code: "ELEMENT_UNAVAILABLE" });
  assert.equal(projected.at(-1).isError, true);
});

test("elements authorizes the full table returned to the caller and leaves the next visible tree full", async () => {
  const calls = [];
  const state = {
    state_id: "tree",
    app: { pid: 42 },
    window: { window_id: 7 },
    elements: [{ index: 0, name: "Window" }],
    text: "Window",
  };
  const sdk = await setupComputerUseRuntime({
    globals: {
      [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
        async call(method, input) {
          calls.push(input);
          return { structuredContent: state, content: [{ type: "text", text: state.text }] };
        },
      },
    },
  });
  const app = await sdk.getApp({ pid: 42, window_id: 7 });
  assert.deepEqual(await app.elements(), state.elements);
  await app.getAXState({ emit: false });
  assert.deepEqual(
    calls.map((input) => input.tree_shown_to_model),
    [false, true, undefined],
  );
  assert.deepEqual(
    calls.map((input) => input.disable_diffing),
    [true, true, true],
  );
});
