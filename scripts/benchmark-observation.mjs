// 只用内存中的控件构造可复现的输入。不会连接桌面或调用原生截图、键盘或鼠标。
import assert from "node:assert/strict";
import { createXa11yProducer } from "../src/helper/producer/xa11y-producer.js";
import { captureElementTree, diffElements } from "../src/helper/producer/producer-tree.js";
import { percentiles } from "./observation-metrics.mjs";

const samples = 40;
const warmup = 5;
const context = { workspaceKey: "fixture", sessionId: "fixture" };
const app_ref = { pid: 42, window_id: 7 };
const children = async () => [];

async function measure(nodes) {
  const fields = Array.from({ length: nodes - 1 }, (_, i) => ({
    role: "text_field",
    stableId: `id-${i}`,
    name: "fixture",
    bounds: { x: 10, y: 20 + i * 30, width: 60, height: 30 },
    actions: ["focus", "set_value"],
    value: "",
    editable: true,
    visible: true,
    children,
  }));
  const win = {
    role: "window",
    stableId: "7",
    raw: { window_id: 7, main: true },
    children: async () => fields,
  };
  const app = { name: "Fixture", pid: 42, windows: async () => [win] };
  const producer = createXa11yProducer({
    loadXa11y: async () => ({ App: { list: async () => [app] } }),
  });
  const observe = () => producer.dispatch("get_app_state", { app_ref }, context);
  const diffMs = [];
  const observeMs = [];
  try {
    let initial = await observe();
    assert.equal(initial.elements.length, nodes);
    let old = await captureElementTree(win, nodes, context);
    for (let i = -warmup; i < samples; i++) {
      fields.at(-1).value = String(i);
      const current = await captureElementTree(win, nodes, context);
      const startDiff = performance.now();
      const changes = diffElements(old.entries, current.entries);
      const elapsedDiff = performance.now() - startDiff;
      const startRead = performance.now();
      const result = await observe();
      const elapsedRead = performance.now() - startRead;
      assert.equal(result.base_state_id, initial.state_id);
      for (const delta of [changes, result.changes]) {
        assert.equal(delta.added_count, 0);
        assert.equal(delta.removed_count, 0);
        assert.equal(delta.updated_count, 1);
        assert.equal(delta.updated[0].index, nodes - 1);
        assert.equal(delta.updated[0].value, String(i));
      }
      if (i >= 0) {
        diffMs.push(elapsedDiff);
        observeMs.push(elapsedRead);
      }
      initial = result;
      old = current;
    }
  } finally {
    await producer.dispose();
  }
  return { nodes, diffMs: percentiles(diffMs), observeMs: percentiles(observeMs) };
}

console.log(
  JSON.stringify(
    {
      mode: "synthetic",
      platform: process.platform,
      node: process.version,
      samples,
      rows: [await measure(32), await measure(10000)],
    },
    null,
    2,
  ),
);
