import assert from "node:assert/strict";
import test from "node:test";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";

// 计时仅覆盖 SDK 解包、校验与展示，不计系统 UI、截图或网络。
for (const nodes of [32, 5000]) {
  test("SDK parses each observation once with " + nodes + " nodes", async (t) => {
    const sizes = 20,
      elapsed = [];
    let i = 0,
      parses = 0,
      screenshots = 0;
    const elements = Array.from({ length: nodes }, (_, index) => ({
      index,
      role: "label",
      name: "row " + index,
      stable_id: "id-" + index,
      value: "text " + index,
    }));
    const responses = Array.from({ length: sizes + 1 }, (_, index) => {
      const state = {
        state_id: "state-" + index,
        app: { pid: 42 },
        window: { window_id: 7 },
        elements,
        text: "tree " + index,
      };
      return {
        structuredContent: state,
        content: [
          { type: "text", text: JSON.stringify(state) },
          { type: "text", text: "[effect_evidence unchanged]" },
        ],
      };
    });
    const globals = {
      nodeRepl: {
        emitStructuredResult(result) {
          assert.equal(result.structuredContent.element_count, nodes);
        },
      },
      [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
        async call(_method, args) {
          if (args.include_screenshot) screenshots++;
          return responses[i++];
        },
      },
    };
    const sdk = await setupComputerUseRuntime({ globals });
    const app = await sdk.getApp({ pid: 42, window_id: 7 });
    const parse = JSON.parse;
    t.mock.method(JSON, "parse", (text, ...args) => {
      if (text.startsWith('{"state_id":')) parses++;
      return parse(text, ...args);
    });
    for (let index = 1; index <= sizes; index++) {
      const start = performance.now();
      const tree = await app.getAXState({ emit: false });
      elapsed.push(performance.now() - start);
      assert.equal(tree, "tree " + index + "\n[effect_evidence unchanged]");
    }
    elapsed.sort((a, b) => a - b);
    const percentile = (p) => Number(elapsed[Math.ceil(sizes * p) - 1].toFixed(3));
    t.diagnostic(
      JSON.stringify({
        platform: process.platform,
        node: process.version,
        nodes,
        samples: sizes,
        p50ms: percentile(0.5),
        p95ms: percentile(0.95),
        parses,
        screenshots,
      }),
    );
    assert.equal(screenshots, 0);
    assert.ok(parses <= sizes, "the same AX payload was decoded repeatedly");
    assert.equal(i, sizes + 1);
  });
}
