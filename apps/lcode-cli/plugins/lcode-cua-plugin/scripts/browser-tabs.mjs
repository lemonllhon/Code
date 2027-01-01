// Windows 原生标签栏。Chrome 可能复用 tab 的 automation ID 且所有关闭按钮同名。
// 仅在窗口、原生祖先链、保留页和整组标签均可独立复验时，才允许按所属标签区分按钮。
const browser =
  /^(?:chrome|google chrome|msedge|microsoft edge|edge|brave(?: browser)?|firefox|mozilla firefox|vivaldi|opera)(?:\.exe)?$/iu;
const closeLabel = /^(?:关闭(?:标签页|选项卡)?|close(?: tab)?)$/iu;
const overlay =
  /^(?:ax)?(?:menu|popupmenu|contextmenu|dialog|alert|alertdialog|modal|modaldialog|modalpanel|systemdialog|sheet|popover|popup)$/iu;
const web =
  /^(?:ax)?(?:document|webarea|webview|webcontents|iframe|edit|textbox|link|hyperlink|menubar)$/iu;
const role = (row) => String(row.role).replace(/[-_ ]/gu, "");
const visible = (row) => row.visible === true && !row.sensitive && !row.editable;
const valid = (box) =>
  Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
const inside = ([x, y, w, h], cx, cy) => cx >= x && cx < x + w && cy >= y && cy < y + h;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function nativeStrip(group, byIndex) {
  const path = [];
  const seen = new Set();
  for (let row = group; row; row = byIndex.get(row.parent_index)) {
    if (seen.has(row) || !visible(row) || web.test(role(row)) || row.name === "ArcWebContents")
      return;
    seen.add(row);
    path.push([row.index, row.role, row.stable_id, row.bounds]);
    if (row.role === "window") return row.depth === 0 ? path : undefined;
  }
}

export function tabWindowOf(state) {
  return {
    app: state.app,
    window: state.window,
    tree_complete: state.tree_complete,
    tree_truncated: state.tree_truncated,
    tree_unavailable_reason: state.tree_unavailable_reason,
    native_tab_background_press: state.native_tab_background_press,
  };
}

// Windows Chromium 工具栏会创建可见但无内容的播报占位符。只容许原生工具栏下这种
// 空叶子，且仍由 Helper 独立核对 UIA 原始类型、窗口类、弹窗标记与控件归属。
function emptyAnnouncement(row, byIndex, parents) {
  const emptyFields = [
    "name",
    "value",
    "description",
    "stable_id",
    "bounds",
    "checked",
    "expanded",
  ];
  if (
    row.role !== "alert" ||
    row.modal ||
    row.sensitive ||
    row.editable ||
    row.focused ||
    row.active ||
    row.focusable ||
    row.selected ||
    parents.has(row.index) ||
    !Array.isArray(row.actions) ||
    row.actions.length ||
    emptyFields.some((key) => row[key] !== null)
  )
    return false;
  let ancestor = byIndex.get(row.parent_index);
  if (!["button", "group"].includes(ancestor?.role)) return false;
  let toolbar = false;
  const seen = new Set();
  while (ancestor) {
    if (
      seen.has(ancestor) ||
      ancestor.modal ||
      ancestor.popup ||
      ancestor.editable ||
      ancestor.sensitive ||
      web.test(role(ancestor)) ||
      overlay.test(role(ancestor)) ||
      ancestor.name === "ArcWebContents"
    )
      return false;
    seen.add(ancestor);
    if (ancestor.role === "window") return toolbar && ancestor.depth === 0;
    if (/^toolbar$/iu.test(role(ancestor))) toolbar = true;
    ancestor = byIndex.get(ancestor.parent_index);
  }
  return false;
}
const memoryUsage = / - (?:内存用量|Memory usage) - [0-9]+(?:[.,][0-9]+)? (?:KB|MB|GB)$/iu;
// Chromium 会给保留页追加变化的内存用量，只有窗口标题也能独立证明原名时才允许归一。
function tabName(tab, title, chromium) {
  if (!chromium || !tab.selected || tab.stable_id !== "view_20" || typeof tab.name !== "string")
    return tab.name;
  const base = tab.name.replace(memoryUsage, "");
  return base && title.startsWith(base + " - ") ? base : tab.name;
}

function inspect(state, ref, title, unfocused, background = false) {
  const { app, window, elements } = state;
  if (
    app.pid !== ref.pid ||
    window.window_id !== ref.window_id ||
    window.window_id_fallback ||
    window.focused !== !unfocused ||
    (background
      ? app.active !== window.focused ||
        window.onscreen !== true ||
        state.tree_complete !== true ||
        state.native_tab_background_press !== true
      : window.onscreen === false || app.active === false) ||
    !browser.test(app.name) ||
    !valid(window.bounds) ||
    !title?.trim() ||
    window.title?.trim() !== title ||
    !Array.isArray(elements) ||
    state.tree_truncated ||
    state.tree_unavailable_reason ||
    state.tree_complete === false
  )
    return;
  const byIndex = new Map(elements.map((row) => [row.index, row]));
  if (byIndex.size !== elements.length) return;
  const parents = new Set(elements.map((row) => row.parent_index));
  const nativeAlerts =
    state.native_tab_background_press === true &&
    state.tree_complete === true &&
    !/firefox/iu.test(app.name);
  if (
    elements.some(
      (row) =>
        row.visible &&
        (row.modal || row.popup || overlay.test(role(row))) &&
        !(nativeAlerts && emptyAnnouncement(row, byIndex, parents)),
    )
  )
    return;
  const groups = elements.filter(
    (row) =>
      row.role === "tab_group" &&
      valid(row.bounds) &&
      elements.some((item) => item.parent_index === row.index && item.role === "tab") &&
      nativeStrip(row, byIndex),
  );
  if (groups.length !== 1) return;
  const group = groups[0];
  const tabs = elements.filter((row) => row.parent_index === group.index && row.role === "tab");
  const names = tabs.map((tab) => tabName(tab, title, nativeAlerts));
  if (
    tabs.filter((row) => row.selected === true).length !== 1 ||
    new Set(tabs.map((tab) => tab.name)).size !== tabs.length ||
    new Set(names).size !== tabs.length
  )
    return;
  const buttons = [];
  for (const tab of tabs) {
    if (
      !visible(tab) ||
      !valid(tab.bounds) ||
      !tab.name?.trim() ||
      typeof tab.selected !== "boolean"
    )
      return;
    if (tab.selected) continue;
    if (
      tab.pinned ||
      tab.is_pinned ||
      tab.isPinned ||
      tab.actions?.some((a) => /unpin|取消固定/iu.test(a)) ||
      /已固定|固定标签|固定选项卡|\bpinned\b/iu.test([tab.name, tab.description].join(" "))
    )
      return;
    const matches = elements.filter(
      (row) => row.parent_index === tab.index && row.role === "button" && closeLabel.test(row.name),
    );
    if (matches.length !== 1) return;
    const b = matches[0];
    if (
      !visible(b) ||
      !b.enabled ||
      !tab.enabled ||
      !b.actions?.includes("press") ||
      !valid(b.bounds)
    )
      return;
    const [x, y, w, h] = b.bounds,
      cx = x + w / 2,
      cy = y + h / 2;
    if (
      !inside(group.bounds, cx, cy) ||
      !inside(window.bounds, cx, cy) ||
      cy - window.bounds[1] > Math.min(200, window.bounds[3] / 3) ||
      tabs.some((other) => inside(other.bounds, cx, cy) !== (other === tab))
    )
      return;
    buttons.push({ index: b.index, tab: tab.name, bounds: b.bounds });
  }
  return {
    tabs: tabs.map((t, i) => [names[i], t.selected]),
    buttons,
    positions: tabs.map((t) => [t.index, t.bounds]),
    path: nativeStrip(group, byIndex),
    window: window.bounds,
    app: app.name,
  };
}

export function tabButtonRequest(binding, method, args) {
  const press = method === "perform_action" && args.action === "press";
  const click =
    method === "left_click" &&
    args.mouse_button === "left" &&
    args.click_count === 1 &&
    !args.modifiers?.length;
  if (
    (!press && !click) ||
    args.target?.type !== "element" ||
    !browser.test(binding.tabWindow?.app.name)
  )
    return;
  const button = binding.elements?.find((row) => row.index === args.target.index);
  if (
    button?.role !== "button" ||
    !closeLabel.test(button.name) ||
    !binding.elements.some((row) => row.index === button.parent_index && row.role === "tab")
  )
    return;
  return { index: button.index, strategy: press || args.strategy === "a11y" ? "a11y" : "event" };
}

export async function closeOtherTabs({
  binding,
  ref,
  title,
  observe,
  signal,
  read,
  ordinaryCall,
  assertOk,
  ErrorType,
  single,
  options,
}) {
  const background = options?.background === true;
  let stage = "binding";
  let unfocused = background;
  let closed = 0;
  let dispatched = false;
  const fail = () => {
    throw new ErrorType("Native browser tabs or selection changed. Stop and check the window.", {
      code: "STALE_STATE",
    });
  };
  const check = () => {
    if (signal.aborted) throw new ErrorType("Computer Use stopped.", { code: "CONTROL_STOPPED" });
  };
  const matches = (candidate, prior, tabs = prior.tabs) =>
    candidate.app === prior.app &&
    equal(candidate.window, prior.window) &&
    equal(candidate.tabs, tabs);
  async function refresh() {
    check();
    const state = await observe();
    check();
    // 后台原生 press 可能让 Chrome 自行激活。只在已派发后的结果核对阶段接受，
    // 后续仍走原生 press，并要求同一窗口持续在前台。预读阶段不得自行改变策略。
    if (
      stage === "result" &&
      unfocused &&
      state.window.focused === true &&
      state.app.active === true
    )
      unfocused = false;
    const current = inspect(state, ref, title, unfocused, background);
    if (!current) fail();
    return current;
  }
  try {
    if (
      options !== undefined &&
      (typeof options?.background !== "boolean" ||
        Object.keys(options).some((k) => k !== "background"))
    )
      fail();
    if (
      background &&
      (single ||
        !ref ||
        binding.requestedWindow?.pid !== ref.pid ||
        binding.requestedWindow?.window_id !== ref.window_id)
    )
      fail();
    if (background && binding.tabWindow?.native_tab_background_press !== true)
      throw new ErrorType("Native background tab support requires an updated Windows Helper.", {
        code: "ACTION_UNAVAILABLE",
      });
    if (
      !ref ||
      typeof title !== "string" ||
      binding.needsObservation ||
      binding.windowFocused !== !background
    )
      fail();
    stage = "observation";
    let strip = single
      ? inspect({ ...binding.tabWindow, elements: binding.elements }, ref, title, background)
      : await refresh();
    if (
      !strip ||
      (single && (!binding.explicitTree || !strip.buttons.some((b) => b.index === single.index)))
    )
      fail();
    while (strip.buttons.length) {
      const next = single
        ? strip.buttons.find((b) => b.index === single.index)
        : strip.buttons.at(-1);
      const original = binding.stateId;
      const preflight = async () => {
        stage = "preflight";
        check();
        const fresh = await read(ref);
        check();
        if (
          binding.stateId !== original ||
          fresh.state_id === original ||
          !equal(strip, inspect(fresh, ref, title, unfocused, background))
        )
          fail();
        stage = "dispatch";
      };
      // 后台只用已复验的原生 press，禁止借用鼠标、激活窗口或回退到事件点击。
      const result = await ordinaryCall(
        "left_click",
        {
          app_ref: ref,
          target: { type: "element", index: next.index },
          mouse_button: "left",
          click_count: 1,
          strategy: background ? "a11y" : (single?.strategy ?? "event"),
        },
        false,
        signal,
        preflight,
        !unfocused,
      );
      const receipt = assertOk("left_click", result);
      if (receipt.action_sent === false || receipt.dispatch_status === "not_sent") fail();
      dispatched = true;
      if (receipt.action_sent !== true) fail();
      check();
      if (single) return result;
      stage = "result";
      const after = await refresh();
      const remaining = strip.tabs.filter(([name]) => name !== next.tab);
      if (!matches(after, strip, remaining)) fail();
      closed++;
      strip = after;
      // 关页后 Chrome 会短暂重排标签。只读取已确认的新集合，连续两帧一致才允许
      // 下一轮预读。不能重发动作，也不能用固定延时猜测动画是否已结束。
      for (let i = 0; strip.buttons.length; i++) {
        if (i === 3) fail();
        const frame = await refresh();
        if (equal(frame, strip)) break;
        if (!matches(frame, strip)) fail();
        strip = frame;
      }
    }
    return { closed, remaining: strip.tabs.length };
  } catch (error) {
    const actionSent =
      dispatched || Boolean(error?.actionSent) || Boolean(binding.needsObservation);
    if (actionSent) binding.needsObservation = true;
    const reason = signal.aborted
      ? "Computer Use stopped."
      : error?.code === "ACTION_UNAVAILABLE"
        ? "Native tab action unavailable. Check browser and Helper support."
        : error?.code === "ELEMENT_UNAVAILABLE"
          ? "Helper could not verify the native tab button. Check the selected tab and Helper version."
          : error?.code === "STALE_STATE"
            ? stage === "binding"
              ? "Browser window binding or foreground/background focus did not match."
              : "The native tab strip or active selection could not be verified during " +
                stage +
                "."
            : "Stopped closing other tabs.";
    throw new ErrorType(reason + " Do not retry or close the selected tab.", {
      code: signal.aborted ? "CONTROL_STOPPED" : (error?.code ?? "STALE_STATE"),
      actionSent,
      dispatchStatus: error?.dispatchStatus,
      details: {
        ...error?.details,
        ...(error?.code === "STALE_STATE" ? { stage } : {}),
        confirmedClosed: closed,
      },
    });
  }
}
