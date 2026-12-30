// 坐标仅在 Helper 内用于命中测试。不能用上次模拟鼠标的位置、窗口中心或调用方坐标代替物理指针。
function windowsReader(koffi) {
  const api = koffi.load("user32.dll");
  const Point = koffi.struct({ x: "int32_t", y: "int32_t" });
  const getCursor = api.func("GetPhysicalCursorPos", "int", [koffi.out(koffi.pointer(Point))]);
  const getWindow = api.func("WindowFromPhysicalPoint", "uintptr_t", [Point]);
  const getAncestor = api.func("uintptr_t GetAncestor(uintptr_t, uint32_t)");
  const getOwner = api.func("uint32_t GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)");
  return () => {
    const point = {};
    if (!getCursor(point)) return;
    const child = getWindow(point);
    if (!child) return;
    // GA_ROOT 而非 GA_ROOTOWNER。模态窗不能被折算成它遮挡的父窗口。
    const handle = getAncestor(child, 2);
    const pid = [0];
    if (!handle || !getOwner(handle, pid)) return;
    return { ...point, window_id: Number(handle), pid: pid[0] };
  };
}

function macReader(koffi) {
  const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
  const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  const point = koffi.struct({ x: "double", y: "double" });
  const create = cg.func("void *CGEventCreate(void *)");
  const location = cg.func("CGEventGetLocation", point, ["void *"]);
  const windows = cg.func("void *CGWindowListCopyWindowInfo(uint32_t, uint32_t)");
  const bounds = cg.func("bool CGRectMakeWithDictionaryRepresentation(void *, void *)");
  const count = cf.func("long CFArrayGetCount(void *)");
  const get = cf.func("void *CFArrayGetValueAtIndex(void *, long)");
  const value = cf.func("void *CFDictionaryGetValue(void *, void *)");
  const number = cf.func("bool CFNumberGetValue(void *, long, _Out_ int64_t *)");
  const release = cf.func("void CFRelease(void *)");
  const key = (name) => koffi.decode(cg.symbol(name, "void *"), "void *");
  const rectKey = key("kCGWindowBounds");
  const pidKey = key("kCGWindowOwnerPID");
  const idKey = key("kCGWindowNumber");
  function readNumber(row, field) {
    const ref = value(row, field);
    const out = [0];
    if (ref && number(ref, 4, out)) return Number(out[0]); // kCFNumberSInt64Type
  }
  return () => {
    const event = create(null);
    if (!event) return;
    let list;
    try {
      const { x, y } = location(event);
      list = windows(1, 0); // kCGWindowListOptionOnScreenOnly，按前后顺序，只读几何和归属。
      if (!list) return;
      const size = count(list);
      for (let i = 0; i < size; i++) {
        const row = get(list, i);
        const rect = row && value(row, rectKey);
        const box = new Float64Array(4);
        if (!rect || !bounds(rect, box)) return;
        if (x < box[0] || x >= box[0] + box[2] || y < box[1] || y >= box[1] + box[3]) continue;
        return { x, y, pid: readNumber(row, pidKey), window_id: readNumber(row, idKey) };
      }
    } finally {
      if (list) release(list);
      release(event);
    }
  };
}

function x11Reader(koffi) {
  const lib = koffi.load("libX11.so.6");
  const open = lib.func("void *XOpenDisplay(const char *)");
  const close = lib.func("int XCloseDisplay(void *)");
  const root = lib.func("unsigned long XDefaultRootWindow(void *)");
  const query = lib.func(
    "int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)",
  );
  return (ref) => {
    const display = open(null);
    if (!display) return;
    try {
      const id = root(display);
      const child = [0],
        x = [0],
        y = [0];
      if (!id || !query(display, id, [0], child, x, y, [0], [0], [0]) || !child[0]) return;
      // 只接受与 AT-SPI 绑定完全相同的窗口号。WM 装饰窗或缺少 XID 时不猜测归属。
      if (Number(child[0]) !== ref.window_id) return;
      return { pid: ref.pid, window_id: Number(child[0]), x: x[0], y: y[0] };
    } finally {
      close(display);
    }
  };
}

let reader;
export async function readPhysicalPointer(ref) {
  const { platform, env } = process;
  if (
    platform === "linux" &&
    (!env.DISPLAY || env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === "wayland")
  )
    return;
  if (!reader) {
    const { default: koffi } = await import("koffi");
    const create = { win32: windowsReader, darwin: macReader, linux: x11Reader }[platform];
    reader ??= create?.(koffi);
  }
  return reader?.(ref);
}
