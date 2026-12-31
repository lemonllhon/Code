import assert from "node:assert/strict";
import test from "node:test";
import { launchDesktopFixture } from "../testing/desktop-fixture.js";
import { createXa11yProducer } from "./producer/xa11y-producer.js";

for (const [method, params, expected] of [
  ["type", { text: "测试" }, { value: "测试", clicked: 0 }],
  ["set_value", { value: "替换" }, { value: "替换", clicked: 0 }],
  ["left_click", {}, { value: "", clicked: 1 }],
]) {
  test(
    "Windows UIA 仅向后台测试控件发出语义动作 " + method,
    {
      timeout: 45_000,
      skip: process.platform !== "win32" || process.env.LCODE_CUA_BACKGROUND_E2E !== "1",
    },
    async (t) => {
      const seed = method === "set_value";
      const app = await launchDesktopFixture(false, { background: true, seed });
      t.after(() => app.close());
      const { App } = await import("@crowecawcaw/xa11y");
      const producer = createXa11yProducer({
        loadXa11y: async () => ({ App, inputSim: () => assert.fail("no global input") }),
      });
      t.after(() => producer.dispose());
      const context = { workspaceKey: "background-fixture", sessionId: "background-fixture" };
      const { pid } = app;
      const windows = await producer.dispatch("list_windows", { app_ref: { pid } }, context);
      const target = windows.find((row) => row.title === app.title);
      assert.ok(Number.isSafeInteger(target?.window_id));
      const app_ref = { pid, window_id: target.window_id };
      const state = await producer.dispatch(
        "get_app_state",
        { app_ref, disable_diffing: true },
        context,
      );
      assert.equal(state.window.focused, false);
      assert.equal(state.app.active, false);
      assert.equal(state.tree_complete, true);
      const control = state.elements.find((row) =>
        method === "left_click"
          ? row.name === "Fixture button" && row.role === "button"
          : row.name === "Fixture input" && row.editable,
      );
      assert.ok(control);
      if (seed) assert.equal(control.value, "seed");
      await producer.dispatch("get_app_state", { app_ref, tree_shown_to_model: false }, context);
      assert.deepEqual(await app.inspect(), {
        clicked: 0,
        focused: false,
        value: seed ? "seed" : "",
      });
      await producer.dispatch(
        method,
        { app_ref, target: control.index, strategy: "a11y", return_state: "none", ...params },
        context,
      );
      // UIA 的接收方可以在处理动作时激活自己。记录实际结果，不模拟 Alt+Tab 干扰用户。
      const { focused, ...result } = await app.inspect();
      assert.deepEqual(result, expected);
      t.diagnostic("Application took focus after UIA " + method + ": " + focused);
    },
  );
}
