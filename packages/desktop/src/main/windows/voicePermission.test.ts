import test from "node:test";
import assert from "node:assert/strict";
import type { Session } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installVoicePermission, isVoiceRenderer } from "./voicePermission.js";

test("microphone request and permission check preserve Electron denials and reject camera or embedded frames", () => {
  const entry = pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
  const sender = { id: 71, getURL: () => entry };
  const hosts = new Map([[71, {}]]);
  type Call = (...args: unknown[]) => unknown;
  let check!: Call;
  let request!: Call;
  const session = {
    setPermissionCheckHandler(fn: Call) {
      check = fn;
    },
    setPermissionRequestHandler(fn: Call) {
      request = fn;
    },
  } as unknown as Session;
  installVoicePermission(session, hosts, {
    isPackaged: true,
    commandLine: { hasSwitch: (name: string) => name === "disable-geolocation" },
  });
  const details = {
    isMainFrame: true,
    requestingUrl: entry,
    mediaType: "audio",
    mediaTypes: ["audio"],
  };
  assert.equal(check(sender, "media", "file://", details), true);
  assert.equal(check(sender, "media", "file://", { ...details, mediaType: "video" }), false);
  assert.equal(check(sender, "deprecated-sync-clipboard-read", "file://", details), false);
  assert.equal(check(sender, "clipboard-sanitized-write", "file://", details), true);
  let granted: boolean | undefined;
  const reply = (value: boolean) => {
    granted = value;
  };
  request(sender, "media", reply, details);
  assert.equal(granted, true);
  request(sender, "media", reply, { ...details, isMainFrame: false });
  assert.equal(granted, false);
  request(sender, "media", reply, { ...details, mediaTypes: ["audio", "video"] });
  assert.equal(granted, false);
  request(sender, "geolocation", reply, details);
  assert.equal(granted, false);
});

test("microphone permission requires the application main document and its live Host", () => {
  const entry = "file:///project/renderer/index.html";
  const page = entry + "?restore=true#settings";
  const sender = { id: 71, getURL: () => page };
  const hosts = new Map([[71, {}]]);
  assert.equal(isVoiceRenderer(hosts, entry, sender, true, page), true);
  assert.equal(isVoiceRenderer(hosts, entry, sender, false, page), false);
  assert.equal(
    isVoiceRenderer(hosts, entry, sender, true, "file:///project/renderer/login.html"),
    false,
  );
  assert.equal(isVoiceRenderer(hosts, entry, sender, true, "https://untrusted.example/"), false);
  assert.equal(
    isVoiceRenderer(
      hosts,
      entry,
      { ...sender, getURL: () => "file:///other/index.html" },
      true,
      page,
    ),
    false,
  );
  assert.equal(isVoiceRenderer(hosts, entry, null, true, page), false);
  assert.equal(isVoiceRenderer(new Map(), entry, sender, true, page), false);
});
