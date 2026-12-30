import assert from "node:assert/strict";
import test from "node:test";
import { getDefaultShortcutBindings } from "@lcode/shared";
import { createDesktopAssistantShortcutOwner } from "./desktopAssistantShortcuts.js";

test("registers default summon/voice/takeover global shortcuts without conflicting with quick conversation", () => {
  const active = new Map<string, () => void>();
  const events: string[] = [];
  const owner = createDesktopAssistantShortcutOwner(
    {
      register(key, cb) {
        if (active.has(key)) return false;
        active.set(key, cb);
        return true;
      },
      unregister(key) {
        active.delete(key);
      },
    },
    {
      onSummon: () => events.push("summon"),
      onVoiceInput: () => events.push("voice"),
      onTakeOver: () => events.push("takeover"),
    },
  );

  // Quick conversation default must never be touched by desktop assistant defaults.
  const quickDefaults = getDefaultShortcutBindings("openQuickConversation");
  assert.deepEqual(quickDefaults, ["CmdOrCtrl+Alt+p"]);
  active.set("CmdOrCtrl+Alt+p", () => events.push("quick"));

  owner.configure(undefined, false);
  assert.deepEqual(owner.status(), {
    summonRegistered: true,
    voiceRegistered: true,
    takeoverRegistered: true,
  });
  assert.equal(active.has("CmdOrCtrl+Alt+d"), true);
  assert.equal(active.has("CmdOrCtrl+Alt+v"), true);
  assert.equal(active.has("CmdOrCtrl+Alt+x"), true);

  active.get("CmdOrCtrl+Alt+d")?.();
  active.get("CmdOrCtrl+Alt+v")?.();
  active.get("CmdOrCtrl+Alt+x")?.();
  assert.deepEqual(events, ["summon", "voice", "takeover"]);

  // Recording mode pauses assistant global shortcuts while preserving quick conversation entry.
  owner.setRecording(true);
  assert.deepEqual(owner.status(), {
    summonRegistered: false,
    voiceRegistered: false,
    takeoverRegistered: false,
  });
  assert.equal(active.has("CmdOrCtrl+Alt+p"), true);
  assert.equal(active.has("CmdOrCtrl+Alt+d"), false);

  // Leaving recording restores all 3 shortcuts.
  owner.setRecording(false);
  assert.deepEqual(owner.status(), {
    summonRegistered: true,
    voiceRegistered: true,
    takeoverRegistered: true,
  });

  // Override conflict reports only conflicting shortcut as unregistered.
  owner.configure({ summonDesktopAssistant: ["CmdOrCtrl+Alt+p"] }, false);
  assert.deepEqual(owner.status(), {
    summonRegistered: false,
    voiceRegistered: true,
    takeoverRegistered: true,
  });

  owner.dispose();
  assert.equal(active.has("CmdOrCtrl+Alt+v"), false);
  assert.equal(active.has("CmdOrCtrl+Alt+x"), false);
  assert.equal(active.has("CmdOrCtrl+Alt+p"), true);
});
