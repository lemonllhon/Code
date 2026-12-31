import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CuaHelperError } from "../broker/broker-protocol.js";
import {
  HELPER_ADDON_ENV,
  HELPER_BUNDLE_ID,
  HELPER_DISPLAY_NAME,
} from "../contracts/broker-helper-constants.js";
import { readMacPermissionGrant } from "./macos-permission-preflight.js";
import { supportsKeyPairs, withPressedInputs } from "./producer/producer-control.js";
import { InputReleaseError, Xa11yProducerError } from "./producer/producer-errors.js";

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
  try {
    if (!configuredPath) {
      return normalizeXa11yModule(await import("@crowecawcaw/xa11y"));
    }
    const loader = await import(pathToFileURL(resolve(configuredPath)).href);
    const load = loader.loadXa11y ?? loader.default;
    return normalizeXa11yModule(await load());
  } catch {
    // 原生模块初始化失败可能没有系统错误码，原始异常还会暴露本机路径。在加载边界统一分类。
    throw new CuaHelperError("Computer Use native component failed to load.", {
      code: "broker_unavailable",
      details: { reasonCode: "NATIVE_UNAVAILABLE" },
    });
  }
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

async function disposePasteResources(lease, simulator, releaseFailed) {
  // 设备释放失败必须传到设备锁与接管回执，不能被剪贴板或适配器的清理异常覆盖。
  try {
    try {
      await lease?.release();
    } finally {
      await simulator?.dispose?.();
    }
  } catch (error) {
    if (!releaseFailed) throw error;
  }
}

export function createPasteAdapter(xa11y, { platform = process.platform, desktop } = {}) {
  return async (request) => {
    const { text, format = "text", signal, checkActive, readFocus } = request;
    let simulator;
    // 原先丢弃 format，把 HTML 源文直接打进目标窗口。富文本只能经受管桌面暂借剪贴板。
    let lease;
    let sent = false;
    let releaseFailed = false;
    try {
      signal?.throwIfAborted();
      simulator = await xa11y.inputSim?.();
      if (!simulator || (format === "text" && typeof simulator.typeText !== "function")) {
        throw new CuaHelperError("xa11y input simulator is unavailable.", {
          code: "broker_unavailable",
          possiblySent: false,
          retryable: false,
        });
      }
      signal?.throwIfAborted();
      if (format === "text") {
        // 初始化输入模拟器时可能切换窗口或同窗焦点，不能只看取消信号。
        await checkActive();
        signal?.throwIfAborted();
        sent = true;
        await simulator.typeText(text);
        return;
      }
      if (
        !desktop ||
        !checkActive ||
        (!supportsKeyPairs(simulator) && typeof simulator.chord !== "function")
      )
        throw new Error("No desktop clipboard");
      const before = await readFocus?.();
      signal?.throwIfAborted();
      lease = await desktop.acquire(request);
      if (!(await lease.verify())) throw new Error("Clipboard changed");
      // 剪贴板验证跨进程，等待期间可能已切换窗口；紧邻发送时重新确认目标。
      await checkActive();
      signal?.throwIfAborted();
      sent = true;
      const modifier = platform === "darwin" ? "Meta" : "Ctrl";
      if (supportsKeyPairs(simulator)) {
        // 按下修饰键同样是异步间隙。失焦、停止或剪贴板换主时，只松键，不再派发粘贴。
        await withPressedInputs(simulator, async (inputs) => {
          await inputs.keyDown(modifier);
          signal?.throwIfAborted();
          if (!(await lease.verify())) throw new Error("Clipboard changed");
          await checkActive();
          signal?.throwIfAborted();
          await inputs.keyDown("v");
        });
      } else {
        await simulator.chord("v", [modifier]);
      }
      // 快捷键受理不能证明目标已读取剪贴板。仅观察同窗口聚焦值变化，超限按结果未知返回。
      const deadline = Date.now() + 1200;
      do {
        signal?.throwIfAborted();
        const after = await readFocus?.();
        if (typeof before === "string" && typeof after === "string" && after !== before) return;
        await delay(40, undefined, { signal });
      } while (Date.now() < deadline);
      throw new Error("No observed change");
    } catch (error) {
      if (error instanceof InputReleaseError) {
        releaseFailed = true;
        throw error;
      }
      if (!sent && (error instanceof CuaHelperError || error instanceof Xa11yProducerError))
        throw error;
      throw new CuaHelperError(
        sent
          ? "Paste was dispatched. Reobserve the target before further input."
          : "Paste requires an active target and a restorable desktop clipboard.",
        {
          code: sent ? "action_unavailable" : signal?.aborted ? "aborted" : "action_unavailable",
          possiblySent: sent,
          retryable: false,
        },
      );
    } finally {
      await disposePasteResources(lease, simulator, releaseFailed);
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
