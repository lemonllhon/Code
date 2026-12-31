import assert from "node:assert/strict";
import test from "node:test";
import {
  clampAssistantBoundsToDisplays,
  validateCommittedAssistantBounds,
} from "./desktopAssistantDisplayBounds.js";
import { resolveDesktopAssistantPlatformCapabilities } from "./desktopAssistantPlatformCapabilities.js";

test("A11 multi-screen bounds clamp negative secondary monitor coords and recover to primary when display is unplugged", () => {
  const primaryDisplay = {
    id: "primary-1",
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    primary: true,
  };
  const leftDisplay = {
    id: "left-2",
    workArea: { x: -1440, y: 0, width: 1440, height: 900 },
    primary: false,
  };
  const dualDisplays = [primaryDisplay, leftDisplay];

  // Valid position on negative-coordinate left secondary display stays on left-2.
  const onLeft = clampAssistantBoundsToDisplays(
    { x: -900, y: 120, width: 468, height: 196, displayId: "left-2" },
    dualDisplays,
    { placement: "floating" },
  );
  assert.equal(onLeft.recovered, false);
  assert.equal(onLeft.bounds.displayId, "left-2");
  assert.equal(onLeft.bounds.x, -900);

  // Unplugging left-2 recovers cleanly into primary-1 visible workArea.
  const recovered = clampAssistantBoundsToDisplays(onLeft.bounds, [primaryDisplay], {
    placement: "floating",
  });
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.reason, "display_removed");
  assert.equal(recovered.bounds.displayId, "primary-1");
  assert.ok(recovered.bounds.x >= 0 && recovered.bounds.x + recovered.bounds.width <= 1920);
  assert.ok(recovered.bounds.y >= 0 && recovered.bounds.y + recovered.bounds.height <= 1040);

  // Out-of-bounds drag commit is clamped strictly within live display workArea.
  const clamped = validateCommittedAssistantBounds({ x: 5000, y: -500, width: 468, height: 196 }, [
    primaryDisplay,
  ]);
  assert.equal(clamped.displayId, "primary-1");
  assert.ok(clamped.x >= 0 && clamped.x + clamped.width <= 1920);
  assert.ok(clamped.y >= 0 && clamped.y + clamped.height <= 1040);
});

test("A11 cross-platform capability matrix surfaces explicit degradation reasons on Windows, macOS, Linux X11, and Linux Wayland", () => {
  const winReady = resolveDesktopAssistantPlatformCapabilities({
    platform: "win32",
    arch: "x64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: true,
      pointerContextAvailable: true,
    },
    shortcutsStatus: { summonRegistered: true, voiceRegistered: true, takeoverRegistered: true },
  });
  assert.equal(winReady.nativeWindowSupported, true);
  assert.equal(winReady.pointerReadOnlySupported, true);
  assert.equal(winReady.displayServer, "win32");
  assert.ok(!winReady.degradationReasons.includes("shortcut_conflict"));

  const macDeniedScreen = resolveDesktopAssistantPlatformCapabilities({
    platform: "darwin",
    arch: "arm64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: false,
      pointerContextAvailable: false,
    },
    macPermissions: { accessibility: "granted", screenRecording: "denied" },
    shortcutsStatus: { summonRegistered: false, voiceRegistered: true, takeoverRegistered: true },
  });
  assert.equal(macDeniedScreen.pointerReadOnlySupported, false);
  assert.ok(macDeniedScreen.degradationReasons.includes("screen_recording_denied"));
  assert.ok(macDeniedScreen.degradationReasons.includes("shortcut_conflict"));
  assert.ok(macDeniedScreen.degradationReasons.includes("native_window_unavailable"));

  const linuxX11Legacy = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "x64",
    env: { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" },
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: false,
      permissionsReady: true,
      pointerContextAvailable: false,
    },
  });
  assert.equal(linuxX11Legacy.displayServer, "x11");
  assert.equal(linuxX11Legacy.alwaysOnTopSupported, true);
  assert.equal(linuxX11Legacy.pointerReadOnlySupported, false);
  assert.ok(linuxX11Legacy.degradationReasons.includes("helper_legacy_incompatible"));

  const linuxWayland = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "x64",
    env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: true,
      pointerContextAvailable: true,
    },
  });
  assert.equal(linuxWayland.displayServer, "wayland");
  assert.equal(linuxWayland.alwaysOnTopSupported, false);
  assert.equal(linuxWayland.pointerReadOnlySupported, false);
  assert.ok(linuxWayland.degradationReasons.includes("wayland_pointer_restricted"));
  assert.ok(linuxWayland.degradationReasons.includes("wayland_positioning_restricted"));
});
