// xa11y 的 App.list 同时依赖 AX 和窗口可见性。授权只能由同一签名进程分别
// 查询这两个系统接口；缓存绑定，确保每次刷新都重新读取 macOS 的返回值。
const nativeChecks = new Map();
const bindings = {
  accessibility: ["ApplicationServices", "bool AXIsProcessTrusted(void)"],
  screen_recording: ["CoreGraphics", "bool CGPreflightScreenCaptureAccess(void)"],
};

export async function queryMacPermission(capability) {
  if (!Object.hasOwn(bindings, capability)) throw new Error("unknown macOS capability");
  const { default: koffi } = await import("koffi");
  let check = nativeChecks.get(capability);
  if (!check) {
    const [framework, signature] = bindings[capability];
    const library = koffi.load(`/System/Library/Frameworks/${framework}.framework/${framework}`);
    check = library.func(signature);
    nativeChecks.set(capability, check);
  }
  return check();
}

export async function readMacPermissionGrant(capability, preflight = queryMacPermission) {
  try {
    const granted = await preflight(capability);
    if (typeof granted === "boolean") return { state: granted ? "granted" : "denied" };
  } catch {
    // 动态库或符号缺失只表示本次查询失败，不能据此让用户重复授权。
  }
  return { state: "unknown", error: "native_preflight_unavailable" };
}
