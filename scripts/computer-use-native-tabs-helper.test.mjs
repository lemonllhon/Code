import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createComputerUseRuntime } from "../packages/lcode-cua/index.js";
import { BrokerError } from "../packages/lcode-cua/src/broker/broker.js";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";
const root = process.env.LCODE_CUA_HELPER_SOURCE;
const title = "Kept - Google Chrome";
const ref = { pid: 410, window_id: 920 };
const box = (x, y, width, height) => ({ x, y, width, height });
const node = (role, bounds, options = {}) => ({
  role,
  bounds,
  pid: 410,
  visible: true,
  enabled: true,
  raw: {},
  children: async () => [],
  ...options,
});
for (const { background, interrupt } of [
  { background: false, interrupt: false },
  { background: false, interrupt: true },
  { background: true, interrupt: false },
  { background: true, interrupt: true },
]) {
  test(
    "external Chrome native tab strip uses " +
      (background ? "native press" : "managed mouse") +
      " (interrupt=" +
      interrupt +
      ")",
    { skip: !root },
    async (t) => {
      const load = (file) => import(pathToFileURL(resolve(root, "src/helper", file)).href);
      const { createHelperBackend } = await load("helper-backend.js");
      const { createXa11yProducer } = await load("producer/xa11y-producer.js");
      const names = ["First", "Kept", "Last"];
      const steps = [];
      let sdk;
      const win = node("window", box(61, -11, 2510, 1462), {
        name: title,
        active: !background,
        raw: { window_id: 920, class_name: "Chrome_WidgetWin_1" },
        children: async () => [
          ...(background
            ? [
                node("toolbar", box(61, 62, 2510, 40), {
                  children: async () => [
                    node("group", null, {
                      children: async () => [
                        node("alert", null, {
                          raw: { class_name: "AXVirtualView", control_type_id: 50020 },
                        }),
                      ],
                    }),
                  ],
                }),
              ]
            : []),
          node("tab_group", box(114, 0, 1098, 62), {
            children: async () =>
              names.map((name, i) => {
                const x = 114 + i * 357;
                return node("tab", box(x, 0, 384, 62), {
                  name,
                  selected: name === "Kept",
                  stableId: "view_20",
                  actions: ["focus", "press", "select"],
                  children: async () => [
                    node("button", box(x + 324, 11, 39, 40), {
                      name: "关闭",
                      actions: ["focus", "press"],
                      owner: name,
                      press: async () => {
                        assert.equal(background, true);
                        assert.notEqual(name, "Kept");
                        steps.push(name);
                        names.splice(names.indexOf(name), 1);
                        // Windows Chrome 可能在 UIA 调用后自行获得焦点。
                        win.active = true;
                      },
                    }),
                  ],
                });
              }),
          }),
        ],
      });
      const producer = createXa11yProducer({
        platform: "win32",
        loadXa11y: async () => ({
          App: {
            list: async () => [
              { pid: 410, name: "Chrome", isForeground: win.active, windows: async () => [win] },
            ],
          },
          inputSim: async () => ({
            click: async (target) => {
              assert.equal(background, false);
              assert.notEqual(target.owner, "Kept");
              steps.push(target.owner);
              names.splice(names.indexOf(target.owner), 1);
            },
          }),
        }),
      });
      const backend = createHelperBackend({ producer });
      const runtime = createComputerUseRuntime({
        brokerSocketPath: "test",
        brokerCapability: "fixture",
        brokerGeneration: 1,
        nativeV2Client: background
          ? undefined
          : {
              async guardPointerAction(method, args, point, runAction, options) {
                assert.equal(method, "left_click");
                assert.equal(args.strategy, "event");
                assert.deepEqual(point, [names.length === 3 ? 1172 : 458, 31]);
                steps.push("borrow");
                try {
                  return {
                    yieldedToHuman: false,
                    dispatched: true,
                    result: await runAction(options.signal),
                  };
                } finally {
                  steps.push("return");
                }
              },
              async dispose() {},
            },
        async callBrokerMethod(req) {
          if (req.method === "broker_info") return backend.broker_info();
          if (req.params.method === "left_click") {
            assert.equal(req.params.context.requireForeground === true, win.active);
            assert.equal(req.params.input.strategy, background ? "a11y" : "event");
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
      });
      const globals = {
        nodeRepl: { write() {}, emitStructuredResult() {} },
        [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
          async call(method, args, options) {
            const result = await runtime.execute({
              toolName: method,
              arguments: args,
              context: {
                runtimeScope: "main",
                turnId: "turn",
                sessionId: "s",
                workspaceKey: "local",
                clientMode: "desktop-continuous",
                deliveryKind: "desktop-continuous",
                requireForeground: options?.requireForeground === true,
              },
            });
            if (interrupt && method === "left_click") await sdk.stop();
            return result;
          },
        },
      };
      sdk = await setupComputerUseRuntime({ globals });
      const app = await sdk.getApp(ref);
      const close = () => app.closeOtherTabs(title, background ? { background: true } : undefined);
      if (interrupt) {
        await assert.rejects(close(), {
          code: "CONTROL_STOPPED",
          actionSent: true,
        });
        assert.deepEqual(steps, background ? ["Last"] : ["borrow", "Last", "return"]);
        assert.deepEqual(names, ["First", "Kept"]);
      } else {
        assert.deepEqual(await close(), { closed: 2, remaining: 1 });
        assert.deepEqual(names, ["Kept"]);
        assert.deepEqual(
          steps,
          background
            ? ["Last", "First"]
            : ["borrow", "Last", "return", "borrow", "First", "return"],
        );
      }
    },
  );
}
