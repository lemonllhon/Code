import assert from "node:assert/strict";
import test from "node:test";
import type { ComputerUseRuntime } from "@lcode/lcode-cua";
import { listTargetWindowsWithRuntime } from "./cuaTargetPreview.js";

const chrome = { name: "Chrome.exe", pid: 101, active: false };
const edge = { name: "Microsoft Edge", pid: 102, active: false };
const window = {
  window_id: 202,
  title: "Fixture - Chrome",
  focused: false,
  onscreen: true,
  bounds: [-100, 20, 1100, 720],
};

async function inventory(
  apps: unknown[],
  windows: Record<number, unknown[] | "failed">,
  options: {
    foregroundOnly?: boolean;
    backgroundBrowserOnly?: boolean;
    platform?: NodeJS.Platform;
  } = {},
) {
  const calls: string[] = [];
  const runtime: ComputerUseRuntime = {
    async execute({ toolName, arguments: args }) {
      calls.push(toolName);
      if (toolName === "list_apps") return { content: [], structuredContent: apps };
      assert.equal(toolName, "list_windows");
      const pid = (args as { app_ref: { pid: number } }).app_ref.pid;
      calls.push(String(pid));
      const data = windows[pid];
      return data === "failed"
        ? { content: [], isError: true }
        : { content: [], structuredContent: data };
    },
    async closeSession() {
      calls.push("close");
    },
    async dispose() {
      calls.push("dispose");
    },
  };
  const result = await listTargetWindowsWithRuntime(
    runtime,
    {
      workspacePath: "/fixture",
      foregroundOnly: options.foregroundOnly ?? false,
      backgroundBrowserOnly: options.backgroundBrowserOnly ?? true,
      pointerContextAvailable: false,
    },
    options.platform ?? "win32",
  );
  assert.deepEqual(calls.splice(-2), ["close", "dispose"]);
  return { result, calls };
}

test("后台浏览器过滤先于预览上限，同一 PID 只返回有几何的可见窗口", async () => {
  const others = Array.from({ length: 20 }, (_, i) => ({
    pid: i + 10,
    name: "Editor",
    active: i === 0,
  }));
  const { result, calls } = await inventory([...others, chrome, { ...edge, active: true }], {
    101: [
      { ...window, window_id: 201, bounds: null },
      window,
      { ...window, window_id: 203, onscreen: false },
      { ...window, window_id: 204, minimized: true },
      { ...window, window_id: 205, bounds: [-32000, -32000, 160, 30] },
    ],
  });
  assert.deepEqual(calls, ["list_apps", "list_windows", "101"]);
  assert.deepEqual(result, {
    ok: true,
    pointerContextAvailable: false,
    windows: [
      {
        pid: 101,
        windowId: 202,
        appDisplayName: "Chrome.exe",
        windowTitle: window.title,
        focused: false,
        backgroundTabCandidate: true,
      },
    ],
  });
});

test("后台浏览器不隐去第二个窗口，过多候选不能截断", async () => {
  const second = { ...window, window_id: 412 };
  const { result } = await inventory([chrome, edge], { 101: [window], 102: [second] });
  assert.ok(result.ok);
  assert.deepEqual(
    result.windows.map((w) => [w.pid, w.windowId, w.backgroundTabCandidate]),
    [
      [101, 202, true],
      [102, 412, true],
    ],
  );
  const many = Array.from({ length: 17 }, (_, i) => ({ ...window, window_id: i + 1 }));
  assert.deepEqual((await inventory([chrome], { 101: many })).result, {
    ok: false,
    reason: "ambiguous_target_window",
  });
  assert.deepEqual(
    (await inventory([chrome, edge], { 101: many.slice(1), 102: "failed" })).result,
    { ok: false, reason: "window-list-failed" },
  );
});

test("同一查询中有候选缺少关键证据或读取失败时拒绝整次结果", async () => {
  for (const other of [
    { window_id: 0 },
    { window_id_fallback: true },
    { pid: 999 },
    { title: " " },
    { title: "a".repeat(257) },
    { focused: undefined },
    { focused: true },
    { onscreen: undefined },
    { bounds: undefined },
    { bounds: [3, 4, 0, 200] },
    { bounds: [1, 2, NaN, 100] },
  ]) {
    const { result } = await inventory([chrome], {
      101: [window, { ...window, window_id: 888, ...other }],
    });
    assert.deepEqual(result, { ok: false, reason: "window-list-failed" }, JSON.stringify(other));
  }
  for (const apps of [
    [chrome, { ...edge, active: undefined }],
    [chrome, { ...edge, pid: null }],
    [chrome, chrome],
  ]) {
    assert.equal((await inventory(apps, { 101: [window], 102: [window] })).result.ok, false);
  }
  assert.equal((await inventory([chrome], { 101: [window, window] })).result.ok, false);
  assert.equal(
    (await inventory([chrome, edge], { 101: [window], 102: "failed" })).result.ok,
    false,
  );
});

test("平台或查询模式不匹配时不枚举，普通预览不新增标记", async () => {
  for (const options of [
    { platform: "linux" },
    { platform: "darwin" },
    { foregroundOnly: true },
  ] as const) {
    const { result, calls } = await inventory([chrome], { 101: [window] }, options);
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
    assert.deepEqual(calls, []);
  }
  const { result } = await inventory([chrome], { 101: [window] }, { backgroundBrowserOnly: false });
  assert.ok(result.ok);
  assert.deepEqual(result.windows, [
    {
      pid: 101,
      windowId: 202,
      appDisplayName: "Chrome.exe",
      windowTitle: window.title,
      focused: false,
    },
  ]);
});
