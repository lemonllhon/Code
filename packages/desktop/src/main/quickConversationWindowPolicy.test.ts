import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  clampQuickConversationBounds,
  createQuickConversationTargets,
  createQuickConversationShortcutOwner,
} from "./quickConversationWindowPolicy.js";

test("悬浮目标按 owner 与 token 路由，旧注销不能清除新目标", () => {
  const targets = createQuickConversationTargets();
  targets.set(1, "old", true);
  targets.set(1, "new", true);
  targets.set(1, "old", false);
  assert.deepEqual(targets.select(), { ownerId: 1, id: "new" });
  targets.set(2, "second", true);
  targets.focus(1);
  assert.deepEqual(targets.select(), { ownerId: 1, id: "new" });
  targets.focus(2);
  assert.deepEqual(targets.select(), { ownerId: 2, id: "second" });
  targets.remove(2);
  assert.equal(targets.select()?.ownerId, 1);
  targets.remove(1);
  assert.equal(targets.select(), null);
});

test("同一桌宠窗口换绑时只接受当前 owner 和目标", () => {
  const targets = createQuickConversationTargets();
  assert.equal(targets.set(1, "old", true, "pet"), true);
  assert.equal(targets.matchesPet(1, "pet", "old"), true);
  assert.equal(targets.set(1, "new", true, "pet"), true);
  assert.equal(targets.set(1, "old", false), false);
  assert.equal(targets.matchesPet(1, "pet"), true);
  assert.equal(targets.matchesPet(1, "pet", "old"), false);
  assert.equal(targets.matchesPet(1, "pet", "new"), true);
  assert.equal(targets.matchesPet(2, "pet", "new"), false);
  assert.equal(targets.matchesPet(1, "new", "new"), false);
  assert.equal(targets.set(1, "new", false), true);
  assert.equal(targets.matchesPet(1, "pet"), false);
});

test("移除显示器和缩小 workArea 后悬浮窗仍可见", () => {
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 3000, y: -100, width: 184, height: 228 },
      { x: 0, y: 20, width: 800, height: 600 },
      "pet",
    ),
    { x: 520, y: 20, width: 280, height: 320 },
  );
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 0, y: 0, width: 184, height: 228 },
      { x: 0, y: 0, width: 120, height: 160 },
      "pet",
    ),
    { x: 0, y: 0, width: 120, height: 160 },
  );
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 3000, y: -800, width: 480, height: 640 },
      { x: -100, y: 20, width: 800, height: 600 },
    ),
    { x: 220, y: 20, width: 480, height: 600 },
  );
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 0, y: 0, width: 300, height: 200 },
    ),
    { x: 0, y: 0, width: 300, height: 200 },
  );
});

test("桌宠气泡画布随缩放保持基准并限制到工作区", () => {
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 790, y: 580, width: 280, height: 320 },
      { x: 0, y: 0, width: 800, height: 600 },
      "pet",
      0.5,
    ),
    { x: 660, y: 440, width: 140, height: 160 },
  );
  assert.deepEqual(
    clampQuickConversationBounds(
      { x: 790, y: 580, width: 280, height: 320 },
      { x: 0, y: 0, width: 800, height: 600 },
      "pet",
      2,
    ),
    { x: 240, y: 0, width: 560, height: 600 },
  );
});

test("全局快捷键只注册一次、覆盖/禁用生效，录制暂停且只注销本功能的键", () => {
  const registered = new Map<string, () => void>();
  const calls: string[] = [];
  let wakes = 0;
  const owner = createQuickConversationShortcutOwner(
    {
      register(key, callback) {
        calls.push(key);
        if (key === "CmdOrCtrl+Alt+x") return false;
        registered.set(key, callback);
        return true;
      },
      unregister(key) {
        registered.delete(key);
      },
    },
    () => wakes++,
  );
  owner.configure(undefined, false);
  owner.configure(undefined, false);
  assert.equal(calls.length, 1);
  registered.get("CmdOrCtrl+Alt+p")!();
  assert.equal(wakes, 1);
  owner.configure(undefined, true);
  assert.equal(registered.size, 0);
  owner.configure(undefined, false);
  assert.equal(registered.size, 1);
  owner.configure({ openQuickConversation: ["CmdOrCtrl+Alt+x"] }, false);
  assert.equal(owner.status().shortcutRegistered, false);
  owner.configure({ openQuickConversation: ["CmdOrCtrl+Alt+p", "CmdOrCtrl+Alt+x"] }, false);
  assert.equal(registered.size, 1);
  assert.equal(owner.status().shortcutRegistered, false);
  owner.configure({ openQuickConversation: [] }, false);
  assert.deepEqual(owner.status().shortcuts, []);
  owner.dispose();
  assert.equal(registered.size, 0);
});

test("桌宠与悬浮快聊子窗口不得关闭 backgroundThrottling，避免拖累共享 Renderer 后台空转", () => {
  const source = readFileSync(
    resolve(import.meta.dirname, "desktopQuickConversationWindows.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /backgroundThrottling\s*:\s*false/u,
    "关闭 backgroundThrottling 会导致隐藏/未聚焦的桌宠子窗口持续满帧合成并拉高主 Renderer CPU",
  );
});
