import assert from "node:assert/strict";
import { launchDesktopFixture } from "../testing/desktop-fixture.js";
import test from "node:test";
import { loadXa11y } from "../../xa11y-native-loader.js";
import { createXa11yProducer } from "./producer/xa11y-producer.js";

// 显式运行真实桌面验收；所有输入仅发送到本测试创建、按 PID/window_id 隔离的窗口。
test(
  "Windows 原生 Helper 仅在测试目标聚焦后输入，前台拒绝时无输入",
  {
    timeout: 45_000,
    skip: process.platform !== "win32" || process.env.LCODE_CUA_FOREGROUND_E2E !== "1",
  },
  async (t) => {
    const app = await launchDesktopFixture(true);
    t.after(() => app.close());
    const producer = createXa11yProducer();
    t.after(() => producer.dispose());
    const context = { workspaceKey: "fixture", sessionId: "fixture" };
    const { pid } = app;
    const nativeWindows = await producer.dispatch("list_windows", { app_ref: { pid } }, context);
    const window = nativeWindows.find((window) => window.title === app.title);
    assert.ok(Number.isSafeInteger(window?.window_id));
    assert.equal(window.focused, false);
    const app_ref = { pid, window_id: window.window_id };
    const xa11y = await loadXa11y();
    const omittedFromInventory = createXa11yProducer({
      loadXa11y: async () => ({
        App: {
          list: async () => (await xa11y.App.list()).filter((item) => item.pid !== pid),
          byPid: (targetPid, options) => xa11y.App.byPid(targetPid, options),
        },
      }),
    });
    t.after(() => omittedFromInventory.dispose());
    const attachedState = await omittedFromInventory.dispatch(
      "get_app_state",
      { app_ref },
      context,
    );
    assert.equal(attachedState.app.pid, pid);
    assert.equal(attachedState.window.window_id, window.window_id);
    const state = await producer.dispatch("get_app_state", { app_ref }, context);
    const field = state.elements.find((row) => row.name === "Fixture input" && row.editable);
    assert.ok(field, "native UIA must expose our editable fixture input");
    // 自检只允许已在前台的受控窗口。实际双窗口中拒绝切回后台目标并确认零输入。
    await assert.rejects(
      producer.dispatch(
        "type",
        { app_ref, target: field.index, text: "blocked", strategy: "event" },
        { ...context, requireForeground: true },
      ),
      { code: "FOREGROUND_REQUIRED", actionSent: false },
    );
    assert.deepEqual(await app.read(), ["", ""]);
    let expected = "fixture only";
    try {
      await producer.dispatch(
        "type",
        {
          app_ref,
          target: field.index,
          text: expected,
          strategy: "event",
          return_state: "none",
        },
        context,
      );
    } catch (error) {
      // 系统前台锁或人工切窗可以合法拒绝聚焦；验证此分支确实没有把输入发往任意窗口。
      assert.equal(error.code, "FOREGROUND_REQUIRED");
      assert.equal(error.actionSent, false);
      expected = "";
      t.diagnostic("Windows foreground policy refused focus; verified fail-closed input.");
    }
    assert.deepEqual(await app.read(), [expected, ""]);
    if (expected) t.diagnostic("Text reached only the intended test window.");
  },
);
