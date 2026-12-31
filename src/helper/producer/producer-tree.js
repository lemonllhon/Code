import { checkActive } from "./producer-control.js";
import { normalizeInstalledAppName } from "../launcher/installed-app-launcher.js";
import {
  TREE_UNAVAILABLE_REASON,
  isPlainObject,
  mapXa11yError,
  producerError,
} from "./producer-errors.js";

const RAW_BUNDLE_ID_KEYS = ["bundle_id", "bundleId", "bundle_identifier", "bundleIdentifier"];
const RAW_WINDOW_ID_KEYS = [
  "window_id",
  "windowId",
  "native_window_id",
  "nativeWindowId",
  "hwnd",
  "cg_window_id",
  "cgWindowId",
  "x11_window_id",
  "xid",
];

export function readProperty(value, key, fallback = null) {
  try {
    return value?.[key] ?? fallback;
  } catch {
    return fallback;
  }
}

function readRaw(value) {
  const raw = readProperty(value, "raw", {});
  return isPlainObject(raw) ? raw : {};
}

function readExplicitString(raw, keys) {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function readWindowId(window) {
  const raw = readRaw(window);
  for (const key of RAW_WINDOW_ID_KEYS) {
    if (Number.isSafeInteger(raw[key]) && raw[key] >= 0) return raw[key];
  }
  const stableId = readProperty(window, "stableId");
  if (typeof stableId === "string" && /^(?:0|[1-9]\d*)$/u.test(stableId)) {
    const parsed = Number(stableId);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  if (typeof stableId === "string") {
    const hwnd = /^hwnd:0x([0-9a-f]+)$/iu.exec(stableId.trim());
    if (hwnd) {
      const parsed = Number.parseInt(hwnd[1], 16);
      // Bug 根因：Windows xa11y 将可回传的原生 HWND 编码在 stableId（hwnd:0x...）中，
      // 旧适配只接受纯十进制 stableId，微信这类自绘窗口因此被错误降级为 window_id:null。
      if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

export function readBounds(value) {
  const bounds = readProperty(value, "bounds");
  if (!isPlainObject(bounds)) return null;
  const fields = [bounds.x, bounds.y, bounds.width, bounds.height];
  return fields.every((field) => typeof field === "number" && Number.isFinite(field))
    ? fields
    : null;
}

export function sameWindowGeometry(captured, current) {
  return (
    captured !== null &&
    current !== null &&
    captured[2] > 0 &&
    captured[3] > 0 &&
    captured.every((value, index) => value === current[index])
  );
}

export function containsDesktopPoint(bounds, point) {
  if (!bounds || !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) {
    return false;
  }
  const [x, y] = point;
  const [left, top, width, height] = bounds;
  return x >= left && x < left + width && y >= top && y < top + height;
}

export function appRecord(app) {
  const root = typeof app?.asElement === "function" ? app.asElement() : undefined;
  const raw = readRaw(root);
  const pid = readProperty(app, "pid");
  const name = readProperty(app, "name");
  return {
    pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
    name: typeof name === "string" ? name : null,
    bundle_id: readExplicitString(raw, RAW_BUNDLE_ID_KEYS),
    active: readProperty(app, "isForeground", false) === true,
  };
}

export function windowRecord(window, index) {
  const raw = readRaw(window);
  const explicitMain = raw.main ?? raw.is_main ?? raw.ax_main;
  const subrole = readExplicitString(raw, ["subrole", "ax_subrole", "axSubrole"]);
  return {
    index,
    window_id: readWindowId(window),
    title: typeof readProperty(window, "name") === "string" ? readProperty(window, "name") : null,
    bounds: readBounds(window),
    main: typeof explicitMain === "boolean" ? explicitMain : null,
    focused: readProperty(window, "active", false) === true,
    onscreen: readProperty(window, "visible", false) === true,
    ...(subrole === null ? {} : { subrole }),
  };
}

export function matchesAppRef(record, ref) {
  return (
    (ref.name === undefined || record.name === ref.name) &&
    (ref.bundle_id === undefined || record.bundle_id === ref.bundle_id) &&
    (ref.pid === undefined || record.pid === ref.pid)
  );
}

function normalizedPlatformIdentity(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim().toLocaleLowerCase("en-US") : "";
}

function normalizedDesktopIdentity(value) {
  const normalized = normalizedPlatformIdentity(value);
  return normalized.endsWith(".desktop") ? normalized.slice(0, -".desktop".length) : normalized;
}

function normalizedRunningAppName(value, platform) {
  if (platform === "win32") return normalizeInstalledAppName(value);
  return normalizedPlatformIdentity(value)
    .replace(/\.(?:app|desktop)$/iu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "");
}

export function matchesLaunchedApp(record, ref, installed, platform) {
  if (!installed && matchesAppRef(record, ref)) return true;
  const recordBundleId = normalizedPlatformIdentity(record.bundle_id);
  const installedIds = [
    ...(installed ? [] : [ref.bundle_id]),
    installed?.bundleId,
    installed?.appId,
  ]
    .map(normalizedPlatformIdentity)
    .filter(Boolean);
  if (recordBundleId && installedIds.includes(recordBundleId)) return true;

  // Bug 根因：launcher 接受 Linux desktop id 的可选后缀，producer 过去却严格比较，
  // 导致应用已经启动且可观察时仍耗尽轮询并误报 APP_NOT_READY。
  const desktopIds = [
    ...(installed || platform !== "linux" ? [] : [ref.bundle_id]),
    installed?.desktopId,
  ]
    .map(normalizedDesktopIdentity)
    .filter(Boolean);
  if (recordBundleId && desktopIds.includes(normalizedDesktopIdentity(recordBundleId))) return true;

  const runningName = normalizedRunningAppName(record.name ?? "", platform);
  const installedNames = [...(installed ? [] : [ref.name]), installed?.name, installed?.executable]
    .map((value) => normalizedRunningAppName(value ?? "", platform))
    .filter(Boolean);
  return runningName.length > 0 && installedNames.includes(runningName);
}

export function internalWindowIdentity(window, record) {
  const stableId = readProperty(window, "stableId");
  // 同一应用重建窗口后可能沿用辅助功能标识。已有原生窗口号时两者必须同时匹配。
  if (typeof stableId === "string" && stableId.length > 0) {
    return `stable:${record.window_id}:${stableId}`;
  }
  if (record.window_id !== null) return `native:${record.window_id}`;
  return null;
}

export function canonicalAppRef(app, window) {
  const ref = {};
  if (app.pid !== null) ref.pid = app.pid;
  else if (app.bundle_id !== null) ref.bundle_id = app.bundle_id;
  else if (app.name !== null) ref.name = app.name;
  if (window?.window_id !== null && window?.window_id !== undefined) {
    ref.window_id = window.window_id;
  }
  return ref;
}

function safeActions(element) {
  const actions = readProperty(element, "actions", []);
  return Array.isArray(actions)
    ? actions.filter((action) => typeof action === "string").toSorted()
    : [];
}

export function popupRole(role) {
  return (
    typeof role === "string" &&
    /^(?:ax)?(?:alert(?:dialog)?|(?:system)?dialog|sheet|popup(?:menu)?|contextmenu|modal(?:dialog|panel)?|menu|popover)$/iu.test(
      role.replace(/[ _-]/gu, ""),
    )
  );
}

function isSensitive(element, role, raw) {
  // 部分后端把受保护输入框映射为普通 text_field，只在原生子角色和属性上标识。
  try {
    if (!raw) return true;
    return (
      /password|secure|protected/iu.test(
        [role, raw.subrole, raw.ax_subrole, raw.axSubrole, raw.uia_control_type].join(" "),
      ) ||
      [
        element.isPassword,
        element.protected,
        element.sensitive,
        raw.isPassword,
        raw.is_password,
        raw.uia_is_password,
        raw.protected,
        raw.password,
        raw.sensitive,
        raw.atspi_protected,
      ].some((flag) => flag === true || flag === 1 || flag === "true")
    );
  } catch {
    return true;
  }
}

function pureElementRow(
  element,
  index,
  parentIndex,
  depth,
  metadata,
  parentSensitive,
  pointerOnly,
) {
  let role, name, visible;
  try {
    role = element.role;
    visible = element.visible;
    if (typeof role !== "string" || !role.trim() || typeof visible !== "boolean")
      metadata.complete = false;
  } catch {
    metadata.complete = false;
  }
  let raw;
  try {
    raw = element.raw ?? {};
  } catch {
    // 读取保护标志失败时不能当作公开字段，也不能作为完整观察证据。
    metadata.complete = false;
    raw = { protected: true };
  }
  const sensitive = parentSensitive || isSensitive(element, role, raw);
  const popup =
    popupRole(role) ||
    popupRole(raw.subrole ?? raw.ax_subrole ?? raw.axSubrole) ||
    raw.modal === true ||
    raw.ax_modal === true;
  const readContent = !pointerOnly && !sensitive;
  if (readContent) {
    try {
      name = element.name;
    } catch {
      metadata.complete = false;
    }
  }
  const value = readContent ? readProperty(element, "value") : null;
  const description = readContent ? readProperty(element, "description") : null;
  const stableId = readProperty(element, "stableId");
  return {
    index,
    parent_index: parentIndex,
    depth,
    kind: typeof role === "string" ? role : null,
    role: typeof role === "string" ? role : null,
    title: typeof name === "string" ? name : null,
    name: typeof name === "string" ? name : null,
    value: typeof value === "string" ? value : null,
    description: typeof description === "string" ? description : null,
    stable_id: typeof stableId === "string" ? stableId : null,
    bounds: readBounds(element),
    actions: safeActions(element),
    enabled: readProperty(element, "enabled", false) === true,
    visible: visible === true,
    ...(sensitive ? { sensitive: true } : {}),
    ...(popup ? { popup: true } : {}),
    focused: readProperty(element, "focused", false) === true,
    active: readProperty(element, "active", false) === true,
    checked: readProperty(element, "checked"),
    selected: readProperty(element, "selected", false) === true,
    expanded: readProperty(element, "expanded"),
    editable: readProperty(element, "editable", false) === true,
    focusable: readProperty(element, "focusable", false) === true,
  };
}

export async function captureElementTree(root, maxElements, context, pointerOnly = false) {
  const entries = [];
  const metadata = { complete: true };
  let treeUnavailable = false;
  async function visit(element, parentIndex, depth, path) {
    checkActive(context);
    if (entries.length >= maxElements) {
      throw producerError("STRUCTURED_STATE_UNAVAILABLE", "accessibility tree exceeds limit");
    }
    const index = entries.length;
    const row = pureElementRow(
      element,
      index,
      parentIndex,
      depth,
      metadata,
      entries[parentIndex]?.row.sensitive,
      pointerOnly,
    );
    entries.push({ handle: element, row, path });
    let children;
    try {
      children = await element.children();
    } catch (error) {
      const mapped = mapXa11yError(error, "STRUCTURED_STATE_UNAVAILABLE");
      if (mapped.code !== "STRUCTURED_STATE_UNAVAILABLE") throw mapped;
      // Bug 根因：自绘窗口的 UIA 子树可能只在 children() 处返回坏数据；直接抛错会让
      // 截图也无法返回，坐标路径因此被错误地当成 Computer Use 不可用。保留已读节点，
      // 由 getAppState 标记降级并继续取图；元素索引只对实际读到的节点有效。
      treeUnavailable = true;
      return;
    }
    if (!Array.isArray(children)) {
      treeUnavailable = true;
      return;
    }
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      await visit(children[childIndex], index, depth + 1, `${path}.${childIndex}`);
    }
  }
  await visit(root, null, 0, "0");
  return {
    entries,
    treeUnavailable,
    complete: !treeUnavailable && metadata.complete && entries.length > 1,
  };
}

function equalElementRows(previous, current) {
  if (previous.sensitive !== current.sensitive || previous.popup !== current.popup) return false;
  // pureElementRow 总是产生同形状的标量、矩形与字符串数组。大树中逐行两次
  // JSON 序列化会重复复制未变的长文本。结构位置仍由 path 标识，忽略重编号。
  for (const key in current) {
    if (key === "index" || key === "parent_index" || key === "depth") continue;
    const a = previous[key];
    const b = current[key];
    if (a === b) continue;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
  }
  return true;
}

// Electron 的 UIA 控件可能没有 stableId，每次读取还会返回新句柄。只在调用方已
// 绑定后台窗口且要求纯语义动作时，使用整棵树复核。不能凭名称、位置或索引单独放行。
export function sameBackgroundControl(before, after, index) {
  const a = before.entries[index],
    b = after.entries[index];
  const row = a?.row;
  if (
    !before.complete ||
    !after.complete ||
    before.window.focused !== false ||
    !before.window.onscreen ||
    !a ||
    !b ||
    row.stable_id ||
    !row.name?.trim() ||
    !row.visible ||
    !row.enabled ||
    row.sensitive ||
    !row.role ||
    readProperty(a.handle, "pid") !== before.app.pid ||
    readProperty(b.handle, "pid") !== before.app.pid ||
    before.entries.length !== after.entries.length
  )
    return false;
  const rect = row.bounds;
  if (
    !rect ||
    rect[2] <= 0 ||
    rect[3] <= 0 ||
    !containsDesktopPoint(before.window.bounds, [rect[0] + rect[2] / 2, rect[1] + rect[3] / 2])
  )
    return false;
  let matches = 0;
  for (let i = 0; i < before.entries.length; i++) {
    const prev = before.entries[i],
      curr = after.entries[i];
    if (
      (prev.row.popup && prev.row.visible) ||
      prev.path !== curr.path ||
      prev.row.parent_index !== curr.row.parent_index ||
      !equalElementRows(prev.row, curr.row)
    )
      return false;
    if (prev.row.name === row.name && prev.row.role === row.role) matches++;
  }
  for (let node = a; node; node = before.entries[node.row.parent_index]) {
    if (
      node.row.sensitive ||
      node.row.popup ||
      /^(?:tab|tab_group|tab_item)$/iu.test(node.row.role)
    )
      return false;
  }
  return matches === 1;
}

export function sameObservedElement(previous, current, shownEntries, currentEntries) {
  if (previous.handle === current.handle) return true;
  const id = previous.row.stable_id;
  if (!id || current.row.stable_id !== id) return false;
  // 焦点复核时稳定控件可能被插入的兄弟节点后移，各自的唯一性必须按各自的树判断。
  return (
    !shownEntries.some((entry) => entry !== previous && entry.row.stable_id === id) &&
    !currentEntries.some((entry) => entry !== current && entry.row.stable_id === id)
  );
}

export function diffElements(previousEntries, currentEntries) {
  const remaining = new Map();
  for (const entry of previousEntries) remaining.set(entry.path, entry.row);
  const added = [];
  const updated = [];
  const removed = [];
  for (const { path, row } of currentEntries) {
    const old = remaining.get(path);
    if (!old) added.push(row);
    else {
      remaining.delete(path);
      if (!equalElementRows(old, row)) updated.push(row);
    }
  }
  for (const row of remaining.values()) {
    removed.push({ index: row.index, stable_id: row.stable_id });
  }
  return {
    added_count: added.length,
    removed_count: removed.length,
    updated_count: updated.length,
    added,
    removed,
    updated,
  };
}

function renderElement(row) {
  const indent = "  ".repeat(row.depth);
  const title = row.title === null ? "" : ` ${JSON.stringify(row.title)}`;
  const value = row.value === null ? "" : ` = ${JSON.stringify(row.value)}`;
  const actions = row.actions.length === 0 ? "" : ` (actions: ${row.actions.join(",")})`;
  return `${indent}[${row.index}] ${row.kind ?? "unknown"}${title}${value}${actions}`;
}

export function renderStateText(app, window, stateId, entries, changes, treeUnavailable) {
  const header = [
    `state_id: ${stateId}`,
    `app: name=${JSON.stringify(app.name)} pid=${app.pid ?? "null"} bundle_id=${JSON.stringify(app.bundle_id)}`,
    `window: title=${JSON.stringify(window.title)} window_id=${window.window_id ?? "null"}`,
  ];
  const treeWarning = treeUnavailable
    ? `tree_unavailable_reason: ${TREE_UNAVAILABLE_REASON}`
    : undefined;
  if (!changes) {
    return [
      ...header,
      ...(treeWarning ? [treeWarning] : []),
      ...entries.map((entry) => renderElement(entry.row)),
    ].join("\n");
  }
  const changedRows = [...changes.added, ...changes.updated].toSorted((a, b) => a.index - b.index);
  const removed = changes.removed.map((row) => `[-${row.index}] removed`);
  return [
    ...header,
    ...(treeWarning ? [treeWarning] : []),
    ...changedRows.map(renderElement),
    ...removed,
  ].join("\n");
}

export function sessionMaps(container, sessionKey) {
  let value = container.get(sessionKey);
  if (!value) {
    value = new Map();
    container.set(sessionKey, value);
  }
  return value;
}
