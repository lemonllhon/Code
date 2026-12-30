import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import test from "node:test";
import { createComputerUseRuntime } from "../packages/lcode-cua/index.js";
import { BrokerError } from "../packages/lcode-cua/src/broker/broker.js";

// 显式传入另一个工作树，联测两边真实执行代码。桌面接口完全替换，不能产生系统输入。
const root = process.env.LCODE_CUA_HELPER_SOURCE;
const url = new URL(
  "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs",
  import.meta.url,
).href;
for (const platform of ["win32", "linux", "darwin"]) {
  test(
    "CUA runtime + Helper verify input, toggle, delayed save and paste focus on " + platform,
    { skip: !root && "Set LCODE_CUA_HELPER_SOURCE to the cua-helper checkout" },
    async () => {
      const { NodeReplSession } =
        await import("../apps/lcode-cli/packages/core/src/repl/node-repl-session.ts");
      const { toMcpRunResult } =
        await import("../apps/lcode-cli/packages/node-repl-host/src/result.ts");
      const fromHelper = (file) => import(pathToFileURL(resolve(root, "src/helper", file)).href);
      const { createXa11yProducer } = await fromHelper("producer/xa11y-producer.js");
      const { createHelperBackend } = await fromHelper("helper-backend.js");
      const { createPasteAdapter } = await fromHelper("helper-permissions.js");
      const base = {
        pid: 42,
        enabled: true,
        visible: true,
        actions: [],
        raw: {},
        bounds: { x: 10, y: 10, width: 120, height: 100 },
        children: async () => [],
      };
      let writes = 0,
        checks = 0,
        saves = 0,
        reads = 0,
        shots = 0,
        pastes = 0,
        leases = 0,
        releases = 0,
        probes = 0;
      const field = {
        ...base,
        role: "text_field",
        stableId: "field",
        name: "Query",
        value: "",
        editable: true,
        focused: true,
        setValue(value) {
          writes++;
          field.value = value;
        },
      };
      const check = {
        ...base,
        role: "checkbox",
        stableId: "check",
        name: "agree",
        checked: false,
        actions: ["press"],
        press() {
          checks++;
          check.checked = !check.checked;
        },
      };
      const saved = { ...base, role: "status", stableId: "saved", name: "已保存" };
      const save = {
        ...base,
        role: "button",
        stableId: "save",
        name: "保存",
        actions: ["press"],
        press() {
          saves++;
        },
      };
      const sibling = { ...field, stableId: "sibling", focused: false };
      const panel = {
        ...base,
        role: "group",
        focused: true,
        stableId: "panel",
        children: async () => [field, sibling],
      };
      const win = {
        ...base,
        role: "window",
        name: "Fixture",
        stableId: "7",
        raw: { window_id: 7, main: true },
        active: true,
        children: async () =>
          saves && ++reads > 1 ? [panel, check, save, saved] : [panel, check, save],
      };
      const app = {
        name: "Fixture",
        pid: 42,
        isForeground: true,
        windows: async () => [win],
        asElement: () => ({
          ...base,
          role: "application",
          name: "Fixture",
          raw: { bundle_id: "test.fixture" },
          children: async () => [win],
        }),
      };
      const driver = {
        App: { list: async () => [app] },
        inputSim: async () => ({
          typeText(text) {
            pastes++;
            field.value = text;
          },
          chord() {
            pastes++;
            field.value = "rendered";
          },
        }),
        screenshot() {
          shots++;
          throw new Error();
        },
      };
      const desktop = {
        async acquire() {
          leases++;
          return {
            verify: async () => true,
            release() {
              releases++;
            },
          };
        },
      };
      const producer = createXa11yProducer({
        platform,
        loadXa11y: async () => driver,
        paste: createPasteAdapter(driver, { platform, desktop }),
      });
      const backend = createHelperBackend({ producer, desktopStatus: () => ({ richPaste: true }) });
      const runtime = createComputerUseRuntime({
        brokerSocketPath: "fixture",
        brokerCapability: "fixture",
        brokerGeneration: 3,
        async callBrokerMethod(req) {
          if (req.method === "broker_info") {
            // 等待协商期间同窗焦点从原输入框转向另一个编辑框，Helper 必须阻止旧请求。
            if (++probes === 3) {
              field.focused = false;
              sibling.focused = true;
            }
            return backend.broker_info();
          }
          try {
            return (await backend.execute(req.params, { connectionSignal: req.signal })).result;
          } catch (error) {
            throw new BrokerError(error.message, error);
          }
        },
      });
      const session = new NodeReplSession({
        restrictProcess: true,
        injectedGlobals: {
          [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
            async call(method, args) {
              return runtime.execute({
                toolName: method,
                arguments: args,
                context: {
                  runtimeScope: "main",
                  turnId: "turn",
                  sessionId: "test",
                  workspaceKey: "local",
                },
              });
            },
          },
        },
      });
      try {
        const result = await session.run(`
 const {setupComputerUseRuntime}=await import("${url}");
 const sdk=await setupComputerUseRuntime({globals:globalThis});
 const app=await sdk.getApp({pid:42,window_id:7});
 await app.elements();
 await app.setValue(2,"测试\\n第二行",{verify:{kind:"value"}});
 await app.click(4,{verify:{kind:"checked",equals:true}});
 await app.click(5,{verify:{kind:"appears",role:"status",name:"已保存"}});
 await app.paste("plain",{verify:{kind:"value",index:2,equals:"plain"}});
 await app.paste("<b>rendered</b>",{format:"html",verify:{kind:"value",index:2,equals:"rendered"}});
 await app.paste("unwanted",{verify:{kind:"value",index:2,equals:"unwanted"}});
 `);
        const mcp = toMcpRunResult(result);
        const text = mcp.content.map((x) => x.text).join("");
        assert.equal(result.error, undefined);
        assert.equal(writes, 1);
        assert.equal(checks, 1);
        assert.equal(saves, 1);
        assert.equal(shots, 0);
        assert.equal(pastes, 2);
        assert.equal(probes, 3);
        assert.equal(leases, 1);
        assert.equal(releases, 1);
        const outcomes = text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.deepEqual(
          outcomes.map((r) => r.status),
          ["confirmed", "confirmed", "confirmed", "confirmed", "confirmed", "not_executed"],
        );
        assert.deepEqual(
          outcomes.map((r) => r.reason),
          [
            "value_matched",
            "checked_matched",
            "appeared",
            "value_matched",
            "value_matched",
            "rejected",
          ],
        );
        assert.deepEqual(
          outcomes.map((r) => r.observations),
          [2, 2, 3, 2, 2, 1],
        );
        assert.ok(!JSON.stringify(mcp).includes("第二行"));
      } finally {
        session.dispose();
        await runtime.dispose();
        await backend.dispose();
      }
    },
  );
}
