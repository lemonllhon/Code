import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";
import {
  createComputerUseRuntime,
  createNativeCuaHelperV2Client,
} from "../packages/lcode-cua/index.js";
import { BrokerError } from "../packages/lcode-cua/src/broker/broker.js";

const root = process.env.LCODE_CUA_HELPER_SOURCE;
const ref = { pid: 42, window_id: 7 };

async function fixture(t, platform) {
  const load = (file) => import(pathToFileURL(resolve(root, "src/helper", file)).href);
  const { createHelperBackend } = await load("helper-backend.js");
  const { createXa11yProducer } = await load("producer/xa11y-producer.js");
  const actions = [],
    writes = [],
    unexpected = [];
  const forbid = (kind) => () => {
    unexpected.push(kind);
    assert.fail(kind);
  };
  const node = (role, name, y, options) => ({
    role,
    name,
    stableId: name,
    pid: ref.pid,
    visible: true,
    enabled: true,
    raw: {},
    bounds: { x: 20, y, width: 200, height: 36 },
    children: async () => [],
    focus: forbid("focus"),
    ...options,
  });
  const button = node("button", "Refresh", 20, {
    actions: ["press"],
    async press() {
      actions.push("press");
    },
  });
  const field = node("text_field", "Search", 60, {
    editable: true,
    value: "seed",
    actions: ["set_value"],
    async typeText(text) {
      actions.push(["type", text]);
      field.value += text;
    },
    async setValue(value) {
      actions.push(["replace", value]);
      field.value = value;
    },
  });
  const area = node("scroll_area", "Results", 100, {
    actions: ["scroll_down"],
    async performAction(action) {
      actions.push(action);
    },
  });
  const win = node("window", "Draft", 0, {
    active: false,
    raw: { window_id: ref.window_id },
    bounds: { x: 0, y: 0, width: 300, height: 200 },
    children: async () => [button, field, area],
  });
  const front = {
    pid: 88,
    name: "Foreground",
    isForeground: true,
    windows: forbid("unrelated window"),
  };
  const target = { pid: ref.pid, name: "Notes", isForeground: false, windows: async () => [win] };
  const producer = createXa11yProducer({
    platform,
    loadXa11y: async () => ({
      App: { list: async () => [front, target], foreground: async () => front },
      inputSim: forbid("input simulation"),
      screenshot: forbid("screenshot"),
    }),
  });
  const backend = createHelperBackend({ producer });
  // 客户端必须处于已配置状态，防止因测试环境缺少二进制而误判跳过鼠标租约。
  const nativeV2Client = createNativeCuaHelperV2Client({
    platform,
    binaryPath: process.execPath,
    spawnProcess: forbid("pointer lease"),
  });
  assert.equal(
    nativeV2Client.shouldGuardTool("left_click", { strategy: "event" }),
    platform === "win32",
  );
  const runtime = createComputerUseRuntime({
    brokerSocketPath: "fixture",
    brokerCapability: "fixture",
    brokerGeneration: 1,
    nativeV2Client,
    async callBrokerMethod(req) {
      if (req.method === "broker_info") return backend.broker_info();
      const { method, input, context } = req.params;
      if (method !== "get_app_state") {
        writes.push(method);
        assert.deepEqual(input.app_ref, ref);
        assert.equal(input.target.type, "element");
        assert.equal(input.strategy, "a11y");
        assert.notEqual(context.requireForeground, true);
      }
      try {
        return (await backend.execute(req.params, { connectionSignal: req.signal })).result;
      } catch (error) {
        throw new BrokerError(error.message, error);
      }
    },
  });
  t.after(async () => {
    await runtime.dispose();
    await backend.dispose();
    assert.deepEqual(unexpected, []);
  });
  const sdk = await setupComputerUseRuntime({
    globals: {
      process: { platform },
      nodeRepl: { write() {}, emitStructuredResult() {} },
      [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
        call: (method, args, options) =>
          runtime.execute({
            toolName: method,
            arguments: args,
            context: {
              runtimeScope: "main",
              turnId: "turn",
              sessionId: "session",
              workspaceKey: "local",
              clientMode: "desktop-continuous",
              deliveryKind: "desktop-continuous",
              requireForeground: options?.requireForeground === true,
            },
          }),
      },
    },
  });
  const app = await sdk.getApp(ref);
  async function observe(name) {
    const state = await app.getState();
    assert.equal(state.app.active, false);
    assert.equal(state.window.focused, false);
    return state.elements.find((row) => row.name === name).index;
  }
  return { app, observe, actions, writes, field, button };
}

for (const platform of ["win32", "darwin", "linux"]) {
  test(
    "background controls through SDK, Broker and Helper on " + platform,
    {
      skip: !root && "Set LCODE_CUA_HELPER_SOURCE to the cua-helper checkout",
    },
    async (t) => {
      const { app, observe, actions, writes, field, button } = await fixture(t, platform);
      const index = await observe("Refresh");
      await app.background.click(index);
      await app.background.typeText(await observe("Search"), " 原文 ");
      assert.equal(field.value, "seed 原文 ");
      await app.background.setValue(await observe("Search"), "替换");
      assert.equal(field.value, "替换");
      await app.background.scroll(await observe("Results"), "down");
      assert.deepEqual(actions, ["press", ["type", " 原文 "], ["replace", "替换"], "scroll_down"]);
      assert.deepEqual(writes, ["left_click", "type", "set_value", "scroll"]);

      // 控件可能已执行但原生回执丢失，既不能重发也不能退回模拟点击。
      button.press = async () => {
        actions.push("unconfirmed");
        throw new Error("Lost native receipt");
      };
      const retryIndex = await observe("Refresh");
      await assert.rejects(app.background.click(retryIndex), {
        actionSent: true,
        dispatchStatus: "possibly_sent",
      });
      await assert.rejects(app.background.click(retryIndex), { code: "STALE_STATE" });
      assert.deepEqual(actions.slice(4), ["unconfirmed"]);
      assert.deepEqual(writes.slice(4), ["left_click"]);
    },
  );
}
