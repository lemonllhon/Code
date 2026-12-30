import { checkActive } from "./producer-control.js";
import { producerError } from "./producer-errors.js";
import { readPhysicalPointer } from "./native-pointer.js";
import {
  captureElementTree,
  containsDesktopPoint,
  readProperty,
  sameWindowGeometry,
} from "./producer-tree.js";

function unavailable() {
  throw producerError(
    "ELEMENT_UNAVAILABLE",
    "No safely identifiable public control under the pointer",
  );
}

function label(value, limit) {
  if (typeof value !== "string") return null;
  return (
    value
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .trim()
      .slice(0, limit) || null
  );
}

function publicTarget(entries, point, pid) {
  let found;
  for (const entry of entries) {
    const { row, handle } = entry;
    if (row.visible && row.sensitive && (!row.bounds || row.bounds[2] <= 0 || row.bounds[3] <= 0))
      unavailable();
    if (!row.visible || !containsDesktopPoint(row.bounds, point)) continue;
    // 用整条命中链判断保护字段，不能让内部标签或包围它的容器泄露内容。
    const owner = readProperty(handle, "pid");
    if (
      row.sensitive ||
      row.editable ||
      /^(?:entry|text_?field|edit|text_?area|combo_?box)$/iu.test(row.role) ||
      (owner !== null && owner !== pid)
    )
      unavailable();
    if (row.depth === 0) continue;
    // 只在同一祖先链上选最深项，不用面积猜测互相重叠的兄弟控件。
    if (found && !entry.path.startsWith(found.path + ".")) unavailable();
    found = entry;
  }
  if (
    !found ||
    !/^[a-zA-Z_][a-zA-Z_0-9-]{0,63}$/u.test(found.row.role) ||
    /^(?:document|web_?area)$/iu.test(found.row.role)
  )
    unavailable();
  for (let current = found; current; current = entries[current.row.parent_index]) {
    if (!current.row.visible || current.row.sensitive || current.row.editable) unavailable();
  }
  const name = label(readProperty(found.handle, "name"), 120);
  const description = label(readProperty(found.handle, "description"), 180);
  if (!name && !description) unavailable();
  return { role: found.row.role, name, description };
}

export async function describePointer(
  ref,
  context,
  { resolveAppAndWindow, isVerifiedForeground, maxElements, readPointer = readPhysicalPointer },
) {
  async function inspect(previous) {
    checkActive(context);
    const resolved = await resolveAppAndWindow(ref, false, context);
    const app = resolved.app.record;
    const window = resolved.window.record;
    if (
      !resolved.windowIdentityStable ||
      resolved.siblingForeground ||
      app.pid !== ref.pid ||
      window.window_id !== ref.window_id ||
      !window.onscreen ||
      !(await isVerifiedForeground(resolved)) ||
      /(?:1password|bitwarden|keepass|lastpass|dashlane|proton[ ._-]?pass|keychain access|钥匙串访问)/iu.test(
        [app.name, app.bundle_id].join(" "),
      )
    )
      unavailable();
    checkActive(context);
    const cursor = await readPointer({ pid: app.pid, window_id: window.window_id });
    const point = [cursor?.x, cursor?.y];
    if (
      cursor?.pid !== ref.pid ||
      cursor?.window_id !== ref.window_id ||
      !containsDesktopPoint(window.bounds, point)
    )
      unavailable();
    if (
      previous &&
      (resolved.targetKey !== previous.resolved.targetKey ||
        !sameWindowGeometry(window.bounds, previous.resolved.window.record.bounds) ||
        previous.point[0] !== point[0] ||
        previous.point[1] !== point[1])
    )
      unavailable();
    checkActive(context);
    return { resolved, point };
  }
  try {
    const before = await inspect();
    const tree = await captureElementTree(
      before.resolved.window.handle,
      maxElements,
      context,
      true,
    );
    if (!tree.complete) unavailable();
    await inspect(before);
    const pointer = publicTarget(tree.entries, before.point, ref.pid);
    return { app: { pid: ref.pid }, window: { window_id: ref.window_id }, pointer };
  } catch {
    // 上游异常可能附带原生控件内容。取消保留控制语义，其他错误不回显底层原文。
    checkActive(context);
    unavailable();
  }
}
