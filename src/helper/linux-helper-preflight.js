import { constants as fsConstants } from "node:fs";
import { access } from "node:fs/promises";
import { CuaHelperError } from "../broker/broker.js";

const LINUX_PREFLIGHT_ERRORS = Object.freeze({
  NO_DISPLAY: "Linux Computer Use Helper requires an X11 or Wayland display session.",
  X11_DISPLAY_REQUIRED: "XA11Y_LINUX_INPUT_BACKEND=x11 requires DISPLAY.",
  INVALID_BACKEND: "Linux Computer Use Helper received an unknown XA11Y_LINUX_INPUT_BACKEND.",
  UINPUT_DENIED: "Linux Wayland Computer Use requires writable /dev/uinput.",
  ATSPI_UNAVAILABLE: "Linux Computer Use Helper AT-SPI capability is unavailable.",
  INPUT_UNAVAILABLE: "Linux Computer Use Helper input simulation capability is unavailable.",
});

function linuxPreflightError(reasonCode) {
  // Linux 预检在 Broker 监听前失败。保留错误类别给受管父进程，避免用原生报错字符串推断失败原因。
  return new CuaHelperError(LINUX_PREFLIGHT_ERRORS[reasonCode], {
    code: "broker_unavailable",
    details: { reasonCode },
  });
}

// 和 Linux 的启动门分开。用户显式检测时只初始化模拟器、检查方法，绝不发送键鼠事件或改写剪贴板。
export async function probeHelperInput(xa11y) {
  try {
    const sim = await xa11y.inputSim();
    try {
      const has = (...names) => names.every((name) => typeof sim[name] === "function");
      return {
        keyboard: has("press", "chord", "keyDown", "keyUp"),
        pointer: has("click", "moveTo", "scroll", "drag", "mouseDown", "mouseUp"),
        text: has("typeText"),
      };
    } finally {
      await sim?.dispose?.();
    }
  } catch {
    return { keyboard: false, pointer: false, text: false };
  }
}

function resolveLinuxInputBackend(env) {
  const sessionType = env.XDG_SESSION_TYPE?.toLowerCase();
  const hasWaylandDisplay = Boolean(env.WAYLAND_DISPLAY?.trim());
  const hasX11Display = Boolean(env.DISPLAY?.trim());
  // 会话类型可能从 SSH 或 systemd 继承，仍需显示连接。混合会话的键鼠后端可显式选择，
  // 原先仅按会话类型检查 uinput 会误拒绝已选择 X11 的 Helper。
  if (!hasWaylandDisplay && !hasX11Display) throw linuxPreflightError("NO_DISPLAY");
  const requested = env.XA11Y_LINUX_INPUT_BACKEND?.toLowerCase() ?? "";
  switch (requested) {
    case "x11":
      if (!hasX11Display) throw linuxPreflightError("X11_DISPLAY_REQUIRED");
      return "x11";
    case "wayland":
    case "uinput":
      return "wayland";
    case "":
    case "auto":
      break;
    default:
      throw linuxPreflightError("INVALID_BACKEND");
  }
  if (sessionType === "wayland" && hasWaylandDisplay) return "wayland";
  if (sessionType === "x11" && hasX11Display) return "x11";
  return hasWaylandDisplay ? "wayland" : "x11";
}

export async function preflightLinuxHelperCapabilities(options) {
  const platform = options?.platform ?? process.platform;
  if (platform !== "linux") return;
  const xa11y = options?.xa11y;
  const inputBackend = resolveLinuxInputBackend(options?.env ?? process.env);
  if (inputBackend === "wayland") {
    try {
      // Bug 根因：只验证 inputSim 能构造会把 /dev/uinput 的权限错误推迟到首个真实输入；
      // 必须由即将执行动作的同一 Helper 进程先做 W_OK 检查，不能由 Host 代查身份。
      await (options?.accessFile ?? access)("/dev/uinput", fsConstants.W_OK);
    } catch {
      throw linuxPreflightError("UINPUT_DENIED");
    }
  }
  try {
    if (!xa11y?.App || typeof xa11y.App.list !== "function") throw new Error("missing App.list");
    const apps = await xa11y.App.list();
    if (!Array.isArray(apps)) throw new Error("invalid App.list result");
  } catch {
    throw linuxPreflightError("ATSPI_UNAVAILABLE");
  }
  try {
    if (typeof xa11y?.inputSim !== "function") throw new Error("missing inputSim");
    const simulator = await xa11y.inputSim();
    if (
      !simulator ||
      (typeof simulator !== "object" && typeof simulator !== "function") ||
      (simulator.dispose !== undefined && typeof simulator.dispose !== "function")
    ) {
      throw new Error("invalid inputSim result");
    }
    // xa11y 0.15 的 InputSim 随 JS wrapper 生命周期释放，没有公开 dispose；未来版本若提供
    // 显式钩子则必须在 ready 前调用并等待完成，当前版本则在函数返回时丢弃唯一局部引用。
    await simulator.dispose?.();
  } catch {
    // Bug 根因：延迟创建 inputSim 会让 Helper 先发布 ready，再在第一次 click/key 时才暴露
    // 原生驱动或权限故障。启动门必须验证初始化和释放都成功，且不能产生输入副作用。
    throw linuxPreflightError("INPUT_UNAVAILABLE");
  }
}
