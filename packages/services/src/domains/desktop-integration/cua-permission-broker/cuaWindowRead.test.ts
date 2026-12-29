import assert from "node:assert/strict";
import test from "node:test";
import type { ComputerUseRuntime, ComputerUseRuntimeExecuteInput } from "@lcode/lcode-cua";
import { probeDesktopWindow } from "./cuaWindowRead.js";

function fixture(response: unknown) {
  const calls: ComputerUseRuntimeExecuteInput[] = [];
  const cleanup: string[] = [];
  const runtime: ComputerUseRuntime = {
    async execute(input) {
      calls.push(input);
      return response;
    },
    async closeSession(context) {
      assert.deepEqual(context, calls[0]?.context);
      cleanup.push("close");
    },
    async dispose() {
      cleanup.push("dispose");
    },
  };
  return { calls, runtime, cleanup };
}

test("explicit capture verifies the same PID and frame without returning image or window content", async () => {
  const content = [
    {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBAASivwwAAAAASUVORK5CYII=",
    },
    {
      type: "text",
      text: JSON.stringify({
        type: "lcode_cua_frame_ref",
        schemaVersion: 1,
        authority: "lcode.cua/open-frame/xa11y-helper",
        frameId: "f",
        contentProtection: "official_cua_frame_v1",
        appRef: { pid: 41 },
        width: 1,
        height: 1,
        mimeType: "image/png",
      }),
    },
  ];
  const state = { app: { pid: 41 }, window: {}, elements: [{ name: "private" }], frame_id: "f" };
  for (const [payload, expected] of [
    [
      { structuredContent: state, content },
      { ok: true, capture: "passed" },
    ],
    [
      { structuredContent: { ...state, elements: [] }, content },
      { ok: false, reason: "window-read-failed", capture: "passed" },
    ],
    [{ structuredContent: state }, { ok: true, capture: "failed" }],
    [
      { structuredContent: { ...state, window: { window_id: 28 } }, content },
      { ok: true, capture: "failed" },
    ],
    [
      { structuredContent: { ...state, frame_id: "different" }, content },
      { ok: true, capture: "failed" },
    ],
    [
      { structuredContent: state, content: [{ ...content[0], data: "broken" }, content[1]] },
      { ok: true, capture: "failed" },
    ],
  ] as const) {
    const sample = fixture(payload);
    assert.deepEqual(
      await probeDesktopWindow(sample.runtime, 41, "/workspace", "identity", true),
      expected,
    );
    assert.deepEqual(sample.calls[0]?.arguments, {
      app_ref: { pid: 41 },
      include_screenshot: true,
    });
    assert.deepEqual(sample.cleanup, ["close", "dispose"]);
  }
});

test("reads the LCode window with one PID-bound observation and returns no window content", async () => {
  const sample = fixture({
    structuredContent: {
      app: { pid: 41 },
      window: { window_id: null },
      elements: [{ name: "private" }],
    },
  });
  assert.deepEqual(await probeDesktopWindow(sample.runtime, 41, "/workspace", "local-key"), {
    ok: true,
  });
  assert.equal(sample.calls.length, 1);
  assert.equal(sample.calls[0]?.toolName, "get_app_state");
  assert.deepEqual(sample.calls[0]?.arguments, { app_ref: { pid: 41 }, include_screenshot: false });
  assert.equal(sample.calls[0]?.context.workspaceKey, "local-key");
  assert.deepEqual(sample.cleanup, ["close", "dispose"]);
});

test("reports unavailable windows separately from malformed or unreadable observations", async () => {
  for (const [response, reason] of [
    [
      {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ code: "app_not_found" }) }],
      },
      "window-not-found",
    ],
    [
      {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ code: "permission_denied" }) }],
      },
      "window-read-failed",
    ],
    [{ structuredContent: { app: { pid: 41 }, window: null, elements: [] } }, "window-not-found"],
    [{ structuredContent: { app: { pid: 41 }, window: {}, elements: [] } }, "window-read-failed"],
    [{ structuredContent: { app: { pid: 99 }, window: {}, elements: [{}] } }, "window-read-failed"],
  ] as const) {
    const sample = fixture(response);
    assert.deepEqual(await probeDesktopWindow(sample.runtime, 41, "/workspace"), {
      ok: false,
      reason,
    });
    assert.deepEqual(sample.cleanup, ["close", "dispose"]);
  }
});
