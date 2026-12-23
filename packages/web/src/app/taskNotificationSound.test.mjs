import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

test("Web forwards the task status only when a silent browser notification is shown", async (t) => {
  const url =
    "data:text/javascript," +
    encodeURIComponent(
      "export const events=[];export const playTaskNotificationSound=status=>events.push(status);",
    );
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "@lcode/ui") return { url, shortCircuit: true };
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { events } = await import(url);
  const { createWebPlatform } = await import("./createWebPlatform.ts");
  let focused = true;
  class Notification {
    static permission = "granted";
    constructor(title, options) {
      if (!title) throw new Error("unavailable");
      events.push(options.silent);
    }
  }
  const originals = ["window", "document"].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  globalThis.window = { Notification };
  globalThis.document = { hasFocus: () => focused };
  const platform = createWebPlatform();
  const show = (status, title = "title") =>
    platform.showTaskNotification({ taskId: "task", title, body: "body", status });
  show("completed");
  focused = false;
  Notification.permission = "denied";
  show("failed");
  Notification.permission = "granted";
  show("completed", "");
  assert.deepEqual(events, []);
  for (const status of [
    "completed",
    "failed",
    "interrupted",
    "permission_request",
    "elicitation_request",
    "plan_approval",
  ]) {
    show(status);
    assert.deepEqual(events.splice(0), [true, status]);
  }
});
