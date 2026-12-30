import { createHash } from "node:crypto";

const overlayRoles =
  /^(?:ax)?(?:menu|popupmenu|contextmenu|dialog|alert|alertdialog|modal|modaldialog|modalpanel|systemdialog|sheet|popover|popup)$/u;

function overlays(rows) {
  const signatures = [];
  for (const row of rows) {
    if (
      row.visible !== true ||
      (!row.popup &&
        !row.modal &&
        !overlayRoles.test(String(row.role).toLowerCase().replace(/[-_ ]/gu, "")))
    )
      continue;
    signatures.push(JSON.stringify([row.role, row.stable_id ?? row.index, row.name, row.bounds]));
  }
  return signatures.sort();
}

function targetMatches(previous, current) {
  if (
    !previous ||
    !current ||
    previous.index !== current.index ||
    previous.parent_index !== current.parent_index ||
    previous.sensitive !== current.sensitive ||
    previous.role !== current.role ||
    previous.stable_id !== current.stable_id ||
    previous.name !== current.name
  )
    return false;
  return (
    !(previous.visible === true && current.visible === false) &&
    !(previous.enabled === true && current.enabled === false)
  );
}

function keyboardTargets(rows) {
  // 回车也能触发按钮。UIA 可能同时标记容器和控件，按 Helper 的先序树只保留同一链上最深的焦点。
  const focused = rows.filter((row) => row.focused === true && row.depth !== 0);
  if (focused.length < 2) return focused;
  const leaf = focused.at(-1);
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const chain = new Set();
  for (let row = leaf; row; row = byIndex.get(row.parent_index)) {
    if (chain.has(row)) return focused;
    chain.add(row);
  }
  return focused.every((row) => chain.has(row)) ? [leaf] : focused;
}

// AX 预读可检测当前可见的菜单和模态层。新弹层覆盖旧控件时，即使索引未动也要重新确认。
export function guardContext(binding, method, args, state, initial) {
  const ref = binding.observedRef;
  if (
    binding.fallback ||
    state.app.pid !== ref?.pid ||
    state.window.window_id !== ref?.window_id ||
    state.window.window_id_fallback
  )
    return "window_changed";
  if (state.tree_unavailable_reason || state.tree_truncated || state.tree_complete === false)
    return "unreadable";
  if (binding.windowFocused === true && state.window.focused === false) return "focus_changed";
  const baseline = binding.elements ?? [];
  const rows = state.elements;
  const prior = overlays(baseline);
  const current = overlays(rows);
  if (
    current.length &&
    (current.length !== prior.length || current.some((id, i) => id !== prior[i]))
  )
    return "unexpected_overlay";
  if (!initial) return;
  if (prior.length !== current.length) return "unexpected_overlay";
  for (const target of [args.target, args.from_target, args.to]) {
    if (target?.type !== "element") continue;
    const previous = baseline.filter((row) => row.index === target.index);
    const old = previous[0];
    const matches = rows.filter((row) => row.index === target.index);
    if (previous.length !== 1 || matches.length !== 1 || !targetMatches(old, matches[0]))
      return "target_changed";
    const same = (row) =>
      old.stable_id
        ? row.stable_id === old.stable_id
        : row.name === old.name && row.role === old.role;
    if (baseline.filter(same).length !== 1 || rows.filter(same).length !== 1)
      return "target_changed";
  }
  if (method === "type" || method === "paste" || method === "key") {
    const before = keyboardTargets(baseline);
    const now = keyboardTargets(rows);
    if (
      now.length !== before.length ||
      before.length > 1 ||
      (before.length && !targetMatches(before[0], now[0]))
    )
      return "focus_changed";
  }
}

// 只比较两次显式请求得到的独立图像。结果仅提示像素来源是否变化，不改变派发条件。
export function compareScreenshot(binding, state, bytes, options, emit) {
  const previous = binding.visual;
  binding.visual = undefined;
  const bounds = state.window.bounds;
  if (
    options?.compareWithPrevious !== true ||
    !bytes?.length ||
    state.screenshot_blank ||
    state.window.window_id_fallback ||
    !Number.isSafeInteger(state.app.pid) ||
    state.app.pid <= 0 ||
    !Number.isSafeInteger(state.window.window_id) ||
    state.window.window_id < 0 ||
    !Array.isArray(bounds) ||
    bounds.length !== 4 ||
    !bounds.every(Number.isFinite) ||
    bounds[2] <= 0 ||
    bounds[3] <= 0
  )
    return;
  const key = JSON.stringify([state.app.pid, state.window.window_id, bounds]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  binding.visual = { key, digest, id: state.state_id };
  if (previous?.key === key && previous.id !== state.state_id) {
    emit(JSON.stringify({ type: "lcode_cua_visual_hint", sameBytes: previous.digest === digest }));
  }
}

// 不走普通 getApp 绑定，避免自动启动应用、替换动作快照或投影错误响应里的整棵树。
export async function describePointer(bridge, ref, signal, ErrorType) {
  const pid = ref?.pid,
    window_id = ref?.window_id;
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(window_id) || window_id < 0)
    throw new ErrorType("Pointer lookup requires a specific running window.", {
      code: "INVALID_APP",
    });
  bridge.assertAvailable?.();
  const result = await bridge.call("get_app_state", {
    app_ref: { pid, window_id },
    pointer_only: true,
    include_screenshot: false,
    tree_shown_to_model: false,
  });
  if (signal.aborted) throw new ErrorType("Computer Use stopped.", { code: "CONTROL_STOPPED" });
  const state = result?.structuredContent;
  const hit = state?.pointer;
  if (
    result?.isError ||
    state?.app?.pid !== pid ||
    state.window?.window_id !== window_id ||
    Object.keys(state).some((key) => !["app", "window", "pointer"].includes(key)) ||
    result.content?.some((block) => block.type !== "text") ||
    typeof hit?.role !== "string" ||
    Object.keys(hit).some((key) => !["role", "name", "description"].includes(key)) ||
    !hit.role.trim() ||
    /password|secure|protected/iu.test(hit.role) ||
    ![hit.name, hit.description].every((value) => value === null || typeof value === "string")
  ) {
    throw new ErrorType(
      "Pointer unavailable for this window. Check the Helper and permissions. Do not capture the screen as a fallback.",
      { code: "ACTION_UNAVAILABLE" },
    );
  }
  return { role: hit.role, name: hit.name, description: hit.description };
}

export function createGuardedInput({ verification, read, ordinaryCall, ErrorType }) {
  // 普通动作同样复核实际窗口。内部预读与动作在同一取消范围，避免 stop 后迟到的读取再次写入。
  let writing = false;
  return (binding, method, args) =>
    verification.ordinary(method, async (signal) => {
      if (writing)
        throw new ErrorType("Await the pending action before sending another.", {
          code: "CONTROLLER_BUSY",
        });
      writing = true;
      try {
        const ref = binding.observedRef;
        if (
          binding.contextInvalid ||
          binding.fallback ||
          (ref &&
            ((binding.appRef.pid !== undefined && binding.appRef.pid !== ref.pid) ||
              (binding.appRef.window_id !== undefined &&
                binding.appRef.window_id !== ref.window_id)))
        )
          throw new ErrorType("The bound window changed. Observe again.", { code: "STALE_STATE" });
        const pinned =
          Number.isSafeInteger(ref?.pid) &&
          ref.pid > 0 &&
          Number.isSafeInteger(ref.window_id) &&
          ref.window_id >= 0;
        const original = binding.stateId;
        const preflight = async () => {
          if (!pinned || binding.treeUnavailable) return;
          const state = await read(ref);
          if (signal.aborted)
            throw new ErrorType("Computer Use stopped.", { code: "CONTROL_STOPPED" });
          const reason =
            binding.stateId !== original || state.state_id === original
              ? "stale_observation"
              : guardContext(binding, method, args, state, true);
          if (reason) {
            binding.contextInvalid = true;
            throw new ErrorType("The target changed. Observe it again before input.", {
              code: "STALE_STATE",
              details: { reason },
            });
          }
        };
        return await ordinaryCall(
          method,
          pinned ? { ...args, app_ref: ref } : args,
          false,
          signal,
          preflight,
        );
      } finally {
        writing = false;
      }
    });
}

// 仅显式观察可更新可寻址目标。验证的内部回读不会成为用户看过的树。
export function rememberObservation(binding, state, tree = true) {
  // 只取截图不能授权新编号。切换窗口时也要废弃旧帧与控件表。
  if (
    binding.observedRef?.pid !== state.app.pid ||
    binding.observedRef?.window_id !== state.window.window_id
  ) {
    binding.elements = undefined;
    binding.frameId = undefined;
  }
  binding.stateId = state.state_id;
  binding.observedRef = { pid: state.app.pid, window_id: state.window.window_id };
  binding.windowFocused = state.window.focused;
  binding.fallback = state.window.window_id_fallback === true;
  binding.treeUnavailable = Boolean(state.tree_unavailable_reason);
  if (!tree) return;
  binding.elements = state.elements;
  binding.needsObservation = false;
  binding.contextInvalid = false;
}
