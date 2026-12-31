import { tabButtonRequest } from "./browser-tabs.mjs";

const directions = new Set(["up", "down", "left", "right"]);
const protectedRole = /password|secure|protected/iu;

function validWindow(state, ref) {
  return (
    !!state &&
    state.tree_complete === true &&
    !state.tree_truncated &&
    !state.tree_unavailable_reason &&
    state.app.pid === ref.pid &&
    state.window.window_id === ref.window_id &&
    !state.window.window_id_fallback &&
    state.window.onscreen === true
  );
}

function control(rows, index) {
  const matches = rows.filter((row) => row.index === index);
  if (matches.length !== 1) return;
  const row = matches[0];
  if (
    row.visible !== true ||
    row.enabled !== true ||
    !row.role ||
    row.sensitive ||
    protectedRole.test(row.role)
  )
    return;
  return row;
}

function supported(row, method, args) {
  if (!row) return false;
  const actions = Array.isArray(row.actions) ? row.actions : [];
  if (method === "left_click") return actions.includes("press");
  if (method === "scroll") return actions.includes("scroll_" + args.scroll_direction);
  if (row.editable !== true) return false;
  // typeText 只向指定控件插入；不以整栏覆盖模拟插入，无法读到原值也不当作空栏。
  if (method === "type") return typeof args.text === "string" && args.text.length > 0;
  return (
    method === "set_value" &&
    actions.includes("set_value") &&
    typeof row.value === "string" &&
    typeof args.value === "string"
  );
}

export function attachBackgroundActions(app, binding, input, ErrorType, assertOk) {
  const unavailable = () =>
    new ErrorType(
      "Background element action unavailable. Do not switch windows or use simulated input.",
      { code: "ACTION_UNAVAILABLE" },
    );

  const run = async (method, index, params) => {
    const ref = binding.requestedWindow;
    const before = binding.tabWindow;
    if (
      !Number.isSafeInteger(ref?.pid) ||
      ref.pid <= 0 ||
      !Number.isSafeInteger(ref.window_id) ||
      ref.window_id < 0 ||
      !binding.explicitTree ||
      binding.contextInvalid ||
      binding.needsObservation ||
      !validWindow(before, ref)
    ) {
      throw new ErrorType(
        "Bind a specific {pid, window_id} and observe its complete control tree again before background input.",
        { code: "STALE_STATE", actionSent: binding.needsObservation },
      );
    }
    if (!Number.isSafeInteger(index) || index < 0) throw unavailable();
    const original = control(binding.elements, index);
    const args = { ...params, target: { type: "element", index }, strategy: "a11y" };
    if (!supported(original, method, args) || tabButtonRequest(binding, method, args))
      throw unavailable();

    // 后台不要求键盘焦点，但预读时窗口、可写性和内容必须仍与这一次显式观察相符。
    // 共用普通动作的串行锁、弹层和控件身份校验，冷启动重试也会重新执行此检查。
    const check = (state) => {
      if (
        !validWindow(state, ref) ||
        state.window.title !== before.window.title ||
        state.app.name !== before.app.name ||
        state.app.bundle_id !== before.app.bundle_id ||
        state.app.active !== before.app.active ||
        state.window.focused !== before.window.focused
      )
        return "window_changed";
      const live = control(state.elements, index);
      if (!supported(live, method, args)) return "target_changed";
      if ((method === "type" || method === "set_value") && live.value !== original.value)
        return "value_changed";
    };

    try {
      const result = await input(binding, method, args, undefined, check);
      // 成功响应仅确认派发。界面可能已变化，不能再拿旧编号继续后台操作。
      binding.contextInvalid = true;
      const receipt = assertOk(method, result);
      if (receipt.action_sent !== true || receipt.dispatch_status === "not_sent") {
        throw new ErrorType("Background input unconfirmed. Observe the result without replaying.", {
          code: "STALE_STATE",
          actionSent: receipt.action_sent !== false && receipt.dispatch_status !== "not_sent",
        });
      }
    } catch (error) {
      if (error?.actionSent) binding.needsObservation = true;
      throw error;
    }
  };

  Object.defineProperty(app, "background", {
    value: Object.freeze({
      click: (index) => run("left_click", index, { mouse_button: "left", click_count: 1 }),
      typeText: (index, text) => run("type", index, { text }),
      setValue: (index, value) => run("set_value", index, { value }),
      async scroll(index, direction) {
        if (!directions.has(direction)) throw unavailable();
        await run("scroll", index, { scroll_direction: direction, scroll_amount: 1 });
      },
    }),
  });
}
