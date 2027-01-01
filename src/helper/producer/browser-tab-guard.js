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

function chromeWindow(entries, app) {
  const root = entries[0].handle;
  return (
    !/firefox/iu.test(app.name) &&
    readProperty(root, "pid") === app.pid &&
    readProperty(root, "raw")?.class_name === "Chrome_WidgetWin_1"
  );
}

// Chrome 的非当前页面会把渲染层中的控件错误地投影到标签栏。只有明确的原生渲染窗口
// 整体位于标签栏下方时才按其裁剪；同窗弹层已在此前独立判定，不参与几何裁剪。
function clippedWebContent(entries, item, app, window, strip) {
  let web = item;
  while (web.row.depth > 2) {
    if (web.row.role === "window") return false;
    web = entries[web.row.parent_index];
  }
  if (
    web.row.depth !== 2 ||
    web.row.role !== "web_area" ||
    web.row.stable_id !== "RootWebArea" ||
    readProperty(web.handle, "raw")?.automation_id !== "RootWebArea"
  )
    return false;
  const host = entries[web.row.parent_index];
  if (
    host.row.role !== "group" ||
    !sameOwner(host, app.pid) ||
    !hasBounds(host.row) ||
    readProperty(host.handle, "pid") !== app.pid ||
    readProperty(host.handle, "raw")?.class_name !== "Chrome_RenderWidgetHostHWND"
  )
    return false;
  const [x, y, w, h] = host.row.bounds;
  const [left, top, width, height] = window.bounds;
  // UIA 对同一条边的像素换算可能向两侧取整，不能容忍渲染窗口越过标签栏边界。
  return (
    y >= strip.bounds[1] + strip.bounds[3] &&
    x >= left - 1 &&
    x + w <= left + width + 1 &&
    y + h <= top + height + 1
  );
}

// Windows Chromium 工具栏把没有内容和位置的播报占位符也标作可见弹窗。
// 仅排除这一种无子项的原生叶子，不改变其他动作的弹窗判断或公开的 UIA 树。
function emptyToolbarAlert(entries, entry) {
  const { row, handle } = entry;
  if (
    row.role !== "alert" ||
    row.name !== null ||
    row.value !== null ||
    row.description !== null ||
    row.stable_id !== null ||
    row.bounds !== null ||
    row.actions.length ||
    row.sensitive ||
    row.editable ||
    row.active ||
    row.focused ||
    row.focusable ||
    row.selected ||
    row.checked !== null ||
    row.expanded !== null ||
    entries[row.index + 1]?.row.parent_index === row.index
  )
    return false;
  const raw = readProperty(handle, "raw");
  if (
    raw?.class_name !== "AXVirtualView" ||
    raw.control_type_id !== 50020 ||
    raw.modal ||
    raw.ax_modal ||
    raw.subrole ||
    raw.ax_subrole ||
    raw.axSubrole
  )
    return false;
  let ancestor = entries[row.parent_index];
  if (!["button", "group"].includes(ancestor?.row.role)) return false;
  let toolbar = false;
  for (; ancestor; ancestor = entries[ancestor.row.parent_index]) {
    const role = ancestor.row.role.replace(/[-_ ]/gu, "").toLowerCase();
    if (
      webSurface.test(role) ||
      ancestor.row.name === "ArcWebContents" ||
      ancestor.row.sensitive ||
      ancestor.row.popup ||
      ancestor.row.editable
    )
      return false;
    if (role === "window") return ancestor.row.depth === 0 && toolbar;
    if (role === "toolbar") toolbar = true;
  }
  return false;
}

// Chrome 会短暂在当前标签的 UIA 名称末尾加上内存提示。只对窗口标题可以独立
// 证实的选中标签计算稳定名称，保留公开树和待关闭标签的完整原名。
const memorySuffix = / - (?:内存用量|Memory usage) - [0-9]+(?:[.,][0-9]+)? (?:KB|MB|GB)$/iu;
function tabName(row, chrome, title) {
  if (!chrome || !row.selected || row.stable_id !== "view_20" || !row.name) return row.name;
  const base = row.name.replace(memorySuffix, "");
  return base.trim() && title.startsWith(base + " - ") ? base : row.name;
}

// Chrome 的标签会复用 view_20，而“关闭”按钮没有稳定 ID。编号、名称、相似几何
// 或某一个 UIA 句柄均不能单独授权关闭，焦点策略在三次比对中必须一致。
export function browserTabSignature(tree, index, app, window, background = false) {
  const expectedFocus = !background;
  if (
    !tree?.complete ||
    window.focused !== expectedFocus ||
    (background && app.active !== false) ||
    !window.onscreen ||
    !supportedBrowser(app) ||
    !window.title?.trim()
  )
    return;
  const { entries } = tree;
  const chrome = chromeWindow(entries, app);
  if (
    !isBrowserTabButton(entries, index) ||
    entries.some(
      (entry) =>
        entry.row.visible && entry.row.popup && !(chrome && emptyToolbarAlert(entries, entry)),
    )
  )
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

  const evidence = [
    [app.pid, app.name, app.active, window.window_id, window.title, window.focused],
  ];
  const record = ({ path, row }, name = row.name) =>
    evidence.push([
      path,
      row.index,
      row.parent_index,
      row.role,
      row.stable_id,
      name,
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
      containsDesktopPoint(row.bounds, center) &&
      !(chrome && clippedWebContent(entries, item, app, window, strip.row))
    )
      return;
    if (
      row.parent_index === tab.row.index &&
      row.role === "button" &&
      closeLabel.test(row.name ?? "")
    )
      closeButtons++;
    if (row.role !== "tab" || row.parent_index !== strip.row.index) continue;
    const name = tabName(row, chrome, window.title);
    if (
      !sameOwner(item, app.pid) ||
      !hasBounds(row) ||
      !name?.trim() ||
      names.has(row.name) ||
      names.has(name)
    )
      return;
    if (containsDesktopPoint(row.bounds, center) !== (item === tab)) return;
    names.add(row.name);
    names.add(name);
    if (row.selected) selected++;
    record(item, name);
  }
  if (selected !== 1 || closeButtons !== 1) return;
  record(button);
  return JSON.stringify(evidence);
}
