import { containsDesktopPoint, readProperty, sameWindowGeometry } from "./producer-tree.js";

const browser =
  /^(?:chrome|google chrome|msedge|edge|microsoft edge|brave|brave browser|vivaldi|opera|firefox|mozilla firefox)(?:\.exe)?$/iu;
export const supportedBrowser = (app) => browser.test(app?.name ?? "");

const closeLabel = /^(?:关闭(?:标签页|选项卡)?|close(?: tab)?)$/iu;
const webSurface =
  /^(?:ax)?(?:document|webarea|webview|webcontents|iframe|edit|textbox|link|hyperlink|menubar|menu|dialog|popup)$/iu;

export function isBrowserTabButton(entries, index) {
  const row = entries?.[index]?.row;
  return (
    row?.role === "button" &&
    closeLabel.test(row.name ?? "") &&
    entries[row.parent_index]?.row.role === "tab"
  );
}

function hasBounds(row) {
  return row.bounds?.[2] > 0 && row.bounds[3] > 0;
}

function pinned(entry) {
  const raw = readProperty(entry.handle, "raw", {});
  return (
    raw.pinned === true ||
    raw.is_pinned === true ||
    raw.isPinned === true ||
    readProperty(entry.handle, "pinned") === true ||
    readProperty(entry.handle, "isPinned") === true ||
    entry.row.actions.some((a) => /unpin|取消固定/iu.test(a)) ||
    /已固定|固定标签|固定选项卡|\bpinned\b/iu.test(
      [entry.row.name, entry.row.description].join(" "),
    )
  );
}

function sameOwner(entry, pid) {
  const owner = readProperty(entry.handle, "pid");
  return (
    (owner === null || owner === pid) &&
    entry.row.visible &&
    !entry.row.sensitive &&
    !entry.row.editable &&
    !entry.row.popup
  );
}

// Chrome 的标签会复用 view_20，而“关闭”按钮没有稳定 ID。只对前台原生标签栏建立
// 完整上下文证据。编号、名称、相似几何或某一个 UIA 句柄均不能单独授权关闭。
export function browserTabSignature(tree, index, app, window) {
  if (!tree?.complete || !window.focused || !window.onscreen || !supportedBrowser(app)) return;
  const { entries } = tree;
  if (!isBrowserTabButton(entries, index) || entries.some(({ row }) => row.visible && row.popup))
    return;
  const button = entries[index];
  const tab = entries[button.row.parent_index];
  const strip = entries[tab.row.parent_index];
  if (
    strip?.row.role !== "tab_group" ||
    !hasBounds(strip.row) ||
    !hasBounds(button.row) ||
    !button.row.enabled ||
    !button.row.actions.includes("press") ||
    !sameOwner(button, app.pid) ||
    !tab.row.enabled ||
    tab.row.selected ||
    pinned(tab)
  )
    return;
  const [x, y, w, h] = button.row.bounds;
  const center = [x + w / 2, y + h / 2];
  if (
    !containsDesktopPoint(strip.row.bounds, center) ||
    !containsDesktopPoint(window.bounds, center) ||
    center[1] - window.bounds[1] > Math.min(200, window.bounds[3] / 3)
  )
    return;

  const evidence = [[app.pid, app.name, window.window_id, window.title]];
  const record = ({ path, row }) =>
    evidence.push([
      path,
      row.index,
      row.parent_index,
      row.role,
      row.stable_id,
      row.name,
      row.bounds,
      row.enabled,
      row.selected,
    ]);
  // 同一窗口可能同时有网页 ARIA tablist 和真正的标签栏。排除网页根、可编辑区与嵌入的子窗口。
  for (let node = strip; node; node = entries[node.row.parent_index]) {
    if (
      !sameOwner(node, app.pid) ||
      webSurface.test(node.row.role.replace(/[-_ ]/gu, "")) ||
      node.row.name === "ArcWebContents" ||
      (node.row.depth > 0 && node.row.role === "window")
    )
      return;
    record(node);
  }
  if (entries[0].row.role !== "window" || !sameWindowGeometry(entries[0].row.bounds, window.bounds))
    return;
  const names = new Set();
  let selected = 0,
    closeButtons = 0;
  for (const item of entries) {
    const { row } = item;
    if (
      item !== button &&
      !button.path.startsWith(item.path + ".") &&
      (row.role === "tab_group" ||
        webSurface.test(String(row.role).replace(/[-_ ]/gu, "")) ||
        row.editable ||
        row.actions.includes("press")) &&
      row.visible &&
      hasBounds(row) &&
      containsDesktopPoint(row.bounds, center)
    )
      return;
    if (
      row.parent_index === tab.row.index &&
      row.role === "button" &&
      closeLabel.test(row.name ?? "")
    )
      closeButtons++;
    if (row.role !== "tab" || row.parent_index !== strip.row.index) continue;
    if (!sameOwner(item, app.pid) || !hasBounds(row) || !row.name?.trim() || names.has(row.name))
      return;
    if (containsDesktopPoint(row.bounds, center) !== (item === tab)) return;
    names.add(row.name);
    if (row.selected) selected++;
    record(item);
  }
  if (selected !== 1 || closeButtons !== 1) return;
  record(button);
  return JSON.stringify(evidence);
}
