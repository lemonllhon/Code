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

function inspect(state, ref, title) {
  const { app, window, elements } = state;
  if (
    app.pid !== ref.pid ||
    window.window_id !== ref.window_id ||
    window.window_id_fallback ||
    window.focused !== true ||
    window.onscreen === false ||
    app.active === false ||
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
  if (elements.some((row) => row.visible && (row.modal || row.popup || overlay.test(role(row)))))
    return;
  const byIndex = new Map(elements.map((row) => [row.index, row]));
  if (byIndex.size !== elements.length) return;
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
  if (
    tabs.filter((row) => row.selected === true).length !== 1 ||
    new Set(tabs.map((row) => row.name)).size !== tabs.length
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
    tabs: tabs.map((t) => [t.name, t.selected]),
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
}) {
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
  async function refresh() {
    check();
    const state = await observe();
    check();
    const current = inspect(state, ref, title);
    if (!current) fail();
    return current;
  }
  try {
    if (
      !ref ||
      typeof title !== "string" ||
      binding.needsObservation ||
      binding.windowFocused !== true
    )
      fail();
    let strip = single
      ? inspect({ ...binding.tabWindow, elements: binding.elements }, ref, title)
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
        check();
        const fresh = await read(ref);
        check();
        if (
          binding.stateId !== original ||
          fresh.state_id === original ||
          !equal(strip, inspect(fresh, ref, title))
        )
          fail();
      };
      // 逐个核实原生按钮后交给现有受管左键路径，沿用审批、指针租约、接管与可信动作反馈。
      const result = await ordinaryCall(
        "left_click",
        {
          app_ref: ref,
          target: { type: "element", index: next.index },
          mouse_button: "left",
          click_count: 1,
          strategy: single?.strategy ?? "event",
        },
        false,
        signal,
        preflight,
        true,
      );
      const receipt = assertOk("left_click", result);
      if (receipt.action_sent === false || receipt.dispatch_status === "not_sent") fail();
      dispatched = true;
      if (receipt.action_sent !== true) fail();
      check();
      if (single) return result;
      const after = await refresh();
      if (
        !equal(
          after.tabs,
          strip.tabs.filter(([name]) => name !== next.tab),
        )
      )
        fail();
      closed++;
      strip = after;
    }
    return { closed, remaining: strip.tabs.length };
  } catch (error) {
    const actionSent =
      dispatched || Boolean(error?.actionSent) || Boolean(binding.needsObservation);
    if (actionSent) binding.needsObservation = true;
    const reason = signal.aborted
      ? "Computer Use stopped."
      : error?.code === "ELEMENT_UNAVAILABLE"
        ? "Helper could not verify the native tab button. Check the foreground tab and Helper version."
        : error?.code === "STALE_STATE"
          ? "The native tab strip or active selection could not be verified."
          : "Stopped closing other tabs.";
    throw new ErrorType(reason + " Do not retry or close the selected tab.", {
      code: signal.aborted ? "CONTROL_STOPPED" : (error?.code ?? "STALE_STATE"),
      actionSent,
      dispatchStatus: error?.dispatchStatus,
      details: { ...error?.details, confirmedClosed: closed },
    });
  }
}
