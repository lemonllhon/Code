import type {
  DesktopAssistantComponentState,
  DesktopAssistantDegradationReason,
  DesktopAssistantPlatformCapabilities,
} from "@lcode/shared";

export interface PlatformCapabilitiesInput {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  componentState?: DesktopAssistantComponentState;
  cuaCapabilities?: {
    cuaEnabled: boolean;
    helperCompatible: boolean;
    permissionsReady: boolean;
    pointerContextAvailable: boolean;
    reason?: string;
  };
  macPermissions?: {
    accessibility?: "granted" | "denied" | "stale" | "unknown";
    screenRecording?: "granted" | "denied" | "stale" | "unknown";
  };
  shortcutsStatus?: {
    summonRegistered: boolean;
    voiceRegistered: boolean;
    takeoverRegistered: boolean;
  };
}

function detectDisplayServer(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): DesktopAssistantPlatformCapabilities["displayServer"] {
  if (platform === "win32") return "win32";
  if (platform === "darwin") return "cocoa";
  if (platform === "linux") {
    const sessionType = env["XDG_SESSION_TYPE"]?.trim().toLowerCase();
    if (sessionType === "wayland" || Boolean(env["WAYLAND_DISPLAY"]?.trim())) return "wayland";
    if (sessionType === "x11" || Boolean(env["DISPLAY"]?.trim())) return "x11";
  }
  return "unknown";
}

/**
 * 按当前平台（Windows / macOS / Linux X11 & Wayland）、权限与 Helper 能力诚实生成能力矩阵与降级原因。
 * 缺失能力绝不伪造可用，也不静默回退整屏截图或全局键盘钩子。
 */
export function resolveDesktopAssistantPlatformCapabilities(
  input: PlatformCapabilitiesInput = {},
): DesktopAssistantPlatformCapabilities {
  const rawPlatform = input.platform ?? process.platform;
  const platform: DesktopAssistantPlatformCapabilities["platform"] =
    rawPlatform === "win32" || rawPlatform === "darwin" || rawPlatform === "linux"
      ? rawPlatform
      : "other";
  const arch = input.arch ?? process.arch;
  const env = input.env ?? process.env;
  const displayServer = detectDisplayServer(rawPlatform, env);
  const reasons = new Set<DesktopAssistantDegradationReason>();

  // Electron globalShortcut 无可靠跨平台松键事件，统一显式降级为按键/点击切换听写，停录仅定稿。
  reasons.add("push_to_talk_degraded_to_toggle");

  const nativeWindowSupported = platform === "win32";
  if (!nativeWindowSupported) {
    reasons.add("native_window_unavailable");
  }

  const alwaysOnTopSupported = displayServer !== "wayland" && displayServer !== "unknown";
  if (displayServer === "wayland") {
    reasons.add("wayland_positioning_restricted");
    reasons.add("wayland_pointer_restricted");
  }

  if (input.componentState === "missing") reasons.add("component_missing");
  if (input.componentState === "incompatible") reasons.add("component_incompatible");

  if (input.macPermissions?.screenRecording === "denied") {
    reasons.add("screen_recording_denied");
  }
  if (input.macPermissions?.accessibility === "denied") {
    reasons.add("accessibility_denied");
  }
  if (input.cuaCapabilities?.reason === "screen_recording_denied") {
    reasons.add("screen_recording_denied");
  }
  if (input.cuaCapabilities?.reason === "accessibility_denied") {
    reasons.add("accessibility_denied");
  }
  if (input.cuaCapabilities?.cuaEnabled && !input.cuaCapabilities.helperCompatible) {
    reasons.add("helper_legacy_incompatible");
  }

  if (
    input.shortcutsStatus &&
    (!input.shortcutsStatus.summonRegistered ||
      !input.shortcutsStatus.voiceRegistered ||
      !input.shortcutsStatus.takeoverRegistered)
  ) {
    reasons.add("shortcut_conflict");
  }

  const pointerReadOnlySupported =
    displayServer !== "wayland" &&
    Boolean(input.cuaCapabilities?.cuaEnabled) &&
    Boolean(input.cuaCapabilities?.helperCompatible) &&
    Boolean(input.cuaCapabilities?.permissionsReady) &&
    Boolean(input.cuaCapabilities?.pointerContextAvailable);

  return {
    platform,
    arch,
    displayServer,
    nativeWindowSupported,
    alwaysOnTopSupported,
    pointerReadOnlySupported,
    pushToTalkMode: "clickToToggle",
    degradationReasons: [...reasons],
  };
}
