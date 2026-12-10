import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CuaHelperError } from "../broker/broker-protocol.js";
import {
  HELPER_ADDON_ENV,
  HELPER_BUNDLE_ID,
  HELPER_DISPLAY_NAME,
} from "../contracts/broker-helper-constants.js";
import { readMacPermissionGrant } from "./macos-permission-preflight.js";

function normalizeXa11yModule(module) {
  // Node 对 CJS 的动态 import 会合成部分具名导出；xa11y 的 App 可能在 namespace 上，
  // screenshot/inputSim 却只在 default 上。必须优先完整 default，否则 Helper 启动后截图必坏。
  if (module?.default && typeof module.default === "object") return module.default;
  if (module && typeof module === "object" && module.App) return module;
  throw new CuaHelperError("xa11y native module is unavailable.", {
    code: "broker_unavailable",
  });
}

export async function loadHelperXa11y(options = {}) {
  const env = options.env ?? process.env;
  const configuredPath = env[HELPER_ADDON_ENV]?.trim();
  if (!configuredPath) {
    return normalizeXa11yModule(await import("@crowecawcaw/xa11y"));
  }
  const loader = await import(pathToFileURL(resolve(configuredPath)).href);
  const load = loader.loadXa11y ?? loader.default;
  if (typeof load !== "function") {
    throw new CuaHelperError("Configured xa11y loader has no load function.", {
      code: "broker_unavailable",
    });
  }
  return normalizeXa11yModule(await load());
}

async function probePermission(xa11y, capability) {
  try {
    if (capability === "screen_recording") {
      const screenshot = await xa11y.screenshot();
      const width = screenshot?.width;
      const height = screenshot?.height;
      const png = screenshot?.toPng?.();
      // 根因：原生绑定在 ABI 不匹配时可能 resolve 空对象；仅以“不抛异常”判 granted
      // 会把不可用的截图权限误报为已授权，因此必须校验真实栅格和 PNG 结果。
      if (
        !Number.isSafeInteger(width) ||
        width <= 0 ||
        !Number.isSafeInteger(height) ||
        height <= 0 ||
        !Buffer.isBuffer(png) ||
        png.length === 0
      ) {
        throw new Error("screen recording probe returned an invalid screenshot");
      }
    } else {
      const apps = await xa11y.App.list();
      if (!Array.isArray(apps)) {
        throw new Error("accessibility probe returned an invalid app list");
      }
    }
    return { state: "granted" };
  } catch (error) {
    return {
      state: "denied",
      error: error instanceof Error ? error.message : "permission probe failed",
    };
  }
}

async function readPermissionCapability(xa11y, capability, grant, checkFunction) {
  if (grant) {
    if (grant.state !== "granted") {
      return { state: grant.state, probe: { ok: false, reason: grant.error ?? "not_granted" } };
    }
    if (!checkFunction)
      return { state: grant.state, probe: { ok: false, classification: "not_probed" } };
    const result = await probePermission(xa11y, capability);
    const probe =
      result.state === "granted"
        ? { ok: true, classification: "functional" }
        : { ok: false, reason: `${capability}_probe_failed` };
    return { state: grant.state, probe };
  }
  if (!checkFunction)
    return { state: "unknown", probe: { ok: false, classification: "not_probed" } };
  const result = await probePermission(xa11y, capability);
  return {
    state: result.state,
    probe: { ok: result.state === "granted", ...(result.error ? { reason: result.error } : {}) },
  };
}

export async function readHelperPermissionStatus(xa11y, options = {}) {
  const isMac = (options.platform ?? process.platform) === "darwin";
  const [axGrant, screenGrant] = isMac
    ? await Promise.all([
        readMacPermissionGrant("accessibility", options.preflight),
        readMacPermissionGrant("screen_recording", options.preflight),
      ])
    : [];
  const [accessibility, screenRecording] = await Promise.all([
    readPermissionCapability(
      xa11y,
      "accessibility",
      axGrant,
      !isMac || screenGrant.state === "granted",
    ),
    readPermissionCapability(
      xa11y,
      "screen_recording",
      screenGrant,
      options.probeScreenCapture === true,
    ),
  ]);
  return {
    available: true,
    platform: options.platform ?? process.platform,
    grant_owner: HELPER_BUNDLE_ID,
    owner: { bundle_id: HELPER_BUNDLE_ID, display_name: HELPER_DISPLAY_NAME },
    accessibility: accessibility.state,
    accessibility_probe_ok: accessibility.probe.ok,
    accessibility_probe: accessibility.probe,
    screen_recording: screenRecording.state,
    screen_capture_probe: screenRecording.probe,
  };
}

export function createPermissionAdapter(xa11y, options) {
  return async ({ capabilities }) => {
    const requested =
      Array.isArray(capabilities) && capabilities.length > 0
        ? capabilities
        : ["accessibility", "screen_recording"];
    const checks = await Promise.all(
      requested.map(async (capability) => {
        const grant =
          (options.platform ?? process.platform) === "darwin"
            ? await readMacPermissionGrant(capability, options.preflight)
            : undefined;
        const check = await readPermissionCapability(xa11y, capability, grant, true);
        return [capability, check];
      }),
    );
    return {
      ready: checks.every(([, check]) => check.probe.ok),
      status: Object.fromEntries(checks.map(([capability, check]) => [capability, check.state])),
    };
  };
}

export function createPasteAdapter(xa11y) {
  return async ({ text }) => {
    const simulator = xa11y.inputSim?.();
    if (!simulator || typeof simulator.typeText !== "function") {
      throw new CuaHelperError("xa11y input simulator is unavailable.", {
        code: "broker_unavailable",
      });
    }
    // xa11y 没有跨平台剪贴板 API；直接注入同一文本可避免覆盖用户剪贴板，同时保留
    // `paste` 的可观察结果。富文本格式降级为文本是开源 Helper 的明确兼容语义。
    // 修复：typeText 抛错时必须在 finally 中释放原生 inputSim 句柄。
    try {
      await simulator.typeText(text);
    } finally {
      await simulator.dispose?.();
    }
  };
}

export async function runHelperPermissionMode(options) {
  const { args, xa11y } = options;
  const capability = args.permissionRequest ?? args.permissionPreflight;
  if (!capability) return undefined;
  const result =
    args.permissionPreflight && (options.platform ?? process.platform) === "darwin"
      ? await readMacPermissionGrant(capability, options.preflight)
      : await probePermission(xa11y, capability);
  await options.logExit?.(args.permissionRequest ? "permission_request" : "permission_preflight", {
    capability,
    state: result.state,
    ...(result.error ? { error: result.error } : {}),
  });
  return { capability, ...result };
}
