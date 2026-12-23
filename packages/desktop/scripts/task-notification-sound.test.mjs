import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { PlatformChannels } from "@lcode/shared";

test("desktop plays the status once after showing a silent system notification", async (t) => {
  const stub = `
    export const events = [];
    export const app = {};
    export const BrowserWindow = { getAllWindows: () => [], fromWebContents: () => null };
    export class Notification {
      static isSupported() { return true; }
      constructor(options) { this.options = options; }
      once() {}
      show() { events.push(["shown", this.options.silent]); }
    }
  `;
  const url = "data:text/javascript," + encodeURIComponent(stub);
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "electron") return { url, shortCircuit: true };
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { events, BrowserWindow } = await import(url);
  const { dispatchTaskNotification } = await import("../src/main/windows/desktopNotifications.ts");
  const dispatch = (status, requestId) =>
    dispatchTaskNotification({
      event: { sender: { send: (...args) => events.push(args) } },
      logger: { info() {}, warn() {} },
      payload: { taskId: "task", title: "title", body: "body", status, requestId },
    });
  assert.equal(dispatch("invalid"), false);
  BrowserWindow.getAllWindows = () => [{ isDestroyed: () => false, isFocused: () => true }];
  assert.equal(dispatch("completed"), false);
  BrowserWindow.getAllWindows = () => [];
  assert.deepEqual(events, []);
  for (const status of [
    "completed",
    "failed",
    "interrupted",
    "permission_request",
    "elicitation_request",
    "plan_approval",
    "feedback_update",
  ]) {
    assert.equal(dispatch(status, "request"), true);
    assert.equal(dispatch(status, "request"), false);
    assert.deepEqual(events.splice(0), [
      ["shown", true],
      [PlatformChannels.TaskNotificationSound, status],
    ]);
  }
  assert.equal(dispatch("plan_approval", "second-request"), true);
});
