import assert from "node:assert/strict";
import test from "node:test";
import { createClipboardLease, formatClipboard } from "./cuaClipboard.js";
import {
  constrainPreviewBounds,
  createPreviewController,
  previewBounds,
} from "./cuaPreviewController.js";

test("preview starts in the bottom corner and retains a dragged position on a left display", () => {
  const area = { x: -1440, y: 40, width: 1440, height: 900 };
  const first = previewBounds(area);
  assert.deepEqual(first, { x: -378, y: 719, width: 360, height: 203 });
  const dragged = { ...first, x: -1400, y: 55 };
  assert.deepEqual(previewBounds(area, dragged), dragged);
});

test("preview remains reachable when a display disappears or the work area shrinks", () => {
  const old = { x: -640, y: 910, width: 360, height: 203 };
  const area = { x: 0, y: 60, width: 1280, height: 720 };
  assert.deepEqual(previewBounds(area, old), { x: 0, y: 577, width: 360, height: 203 });
  const small = { x: 40, y: 10, width: 560, height: 90 };
  const resized = constrainPreviewBounds(small, old);
  assert.equal(resized.x, small.x);
  assert.equal(resized.y, small.y);
  assert.equal(resized.height, small.height);
  assert.equal(resized.width, 160);
});

test("a finished drag keeps the native size at fractional DPI and clamps by actual edges", () => {
  const area = { x: 0, y: 0, width: 1440, height: 900 };
  const measured = { x: 137, y: 45, width: 364, height: 206 };
  assert.deepEqual(constrainPreviewBounds(area, measured), measured);
  assert.deepEqual(constrainPreviewBounds(area, { ...measured, x: 1350, y: -50 }), {
    ...measured,
    x: 1076,
    y: 0,
  });
});

test("rich clipboard refuses unpreservable formats, restores owned text, never overwrites user copies", () => {
  let data: { text: string; html?: string } = { text: "original" };
  let types = ["text/plain"];
  const lease = createClipboardLease({
    readText: () => data.text,
    readHTML: () => data.html ?? "",
    write(value) {
      data = { text: "", ...value };
      types = value.html ? ["text/plain", "text/html"] : ["text/plain"];
    },
    clear() {
      data = { text: "" };
    },
    availableFormats: () => types,
  });
  const owner = {};
  const input = { text: "**Hello**", format: "md" as const };
  assert.equal(lease.acquire(owner, "a", input), true);
  assert.match(data.html!, /<strong>Hello<\/strong>/);
  assert.equal(data.text, "Hello");
  assert.equal(lease.verify(owner, "a"), true);
  assert.equal(lease.acquire({}, "b", input), false);
  lease.release({}, "a");
  assert.equal(data.text, "Hello");
  lease.release(owner, "a");
  assert.equal(data.text, "original");
  assert.ok(lease.acquire(owner, "b", input));
  data = { text: "new user data" };
  assert.equal(lease.verify(owner, "b"), false);
  lease.release(owner, "b");
  assert.equal(data.text, "new user data");
  types = ["image/png"];
  assert.equal(lease.acquire(owner, "c", input), false);
});
test("partial clipboard writes roll back only our text and a busy OS cannot break cleanup", () => {
  const owner = {};
  let current: { text?: string; html?: string } = { text: "before" };
  let mode: "strip" | "replace" | "busy" | "ok" = "strip";
  const lease = createClipboardLease({
    availableFormats: () => (current.html ? ["text/html", "text/plain"] : ["text/plain"]),
    readText: () => current.text ?? "",
    readHTML: () => current.html ?? "",
    write(data) {
      if (mode === "busy") throw new Error("busy");
      current =
        mode === "replace"
          ? { text: "someone else" }
          : mode === "strip"
            ? { text: data.text }
            : data;
    },
    clear: () => {
      current = {};
    },
  });
  const input = { format: "html" as const, text: "<b>new</b>" };
  assert.equal(lease.acquire(owner, "one", input), false);
  assert.equal(current.text, "before");
  mode = "replace";
  assert.equal(lease.acquire(owner, "two", input), false);
  assert.equal(current.text, "someone else");
  mode = "ok";
  assert.ok(lease.acquire(owner, "three", input));
  mode = "busy";
  assert.doesNotThrow(() => lease.release(owner, "three"));
  assert.equal(lease.acquire(owner, "four", input), false);
  mode = "ok";
  assert.ok(lease.acquire(owner, "five", input));
  lease.release(owner, "five");
});
test("rich content keeps text and formatting without loading executable or external markup", () => {
  const rich = formatClipboard({
    format: "html",
    text: '<b onclick="bad()">你好</b><img src="https://example.com"><script>bad()</script>',
  });
  assert.match(rich.html, /<b>你好<\/b>/);
  assert.doesNotMatch(rich.html, /onclick|img|script|https:/);
  assert.match(rich.text, /你好/);
});
test("late window readiness and focus loss cannot resurrect a closed preview", async () => {
  const loaded = Promise.withResolvers<void>();
  let shows = 0,
    closes = 0;
  const state = createPreviewController(() => ({
    show: () => {
      shows++;
    },
    destroy: () => {
      closes++;
    },
    load: async () => loaded.promise,
  }));
  const pending = state.show("one");
  state.hide();
  loaded.resolve();
  await pending;
  assert.equal(shows, 0);
  assert.equal(closes, 1);
  await state.show("two");
  assert.equal(shows, 1);
  state.hide();
  assert.equal(closes, 2);
});
test("preview controller exposes active focus state so dragging does not self-dismiss", async () => {
  let focused = false;
  const state = createPreviewController(() => ({
    show: () => {},
    destroy: () => {
      focused = false;
    },
    load: async () => {},
    isFocused: () => focused,
  }));
  assert.equal(state.isFocused(), false);
  await state.show("frame");
  focused = true;
  assert.equal(state.isFocused(), true);
  state.hide();
  assert.equal(state.isFocused(), false);
});
