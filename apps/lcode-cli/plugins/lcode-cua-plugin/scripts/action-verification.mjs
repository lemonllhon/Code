// 只有 SDK 负责组合「一次写入 + 条件回读」。不新增底层工具，不保存输入或历史树。
import { setTimeout as delay } from "node:timers/promises";
import { createScrollCheck } from "./scroll-evidence.mjs";

const kinds = {
  appears: ["role", "name"],
  disappears: ["role", "name"],
  changed: ["index"],
  scrolled: ["index"],
  value: ["index", "equals"],
  checked: ["equals"],
};
const changeMethods = new Set(["left_click", "key", "perform_action"]);
const confirmedReasons = new Set([
  "appeared",
  "disappeared",
  "value_changed",
  "scrolled",
  "value_matched",
  "checked_matched",
]);

function parseGoal(verify, method, args) {
  if (!verify || typeof verify !== "object" || Array.isArray(verify)) return;
  const { kind, timeoutMs = 1500 } = verify;
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(kinds, kind) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 5000 ||
    Object.keys(verify).some(
      (key) => key !== "kind" && key !== "timeoutMs" && !kinds[kind].includes(key),
    )
  )
    return;
  if (method === "left_click" && args.click_count !== 1) return;
  if (kind === "appears" || kind === "disappears") {
    if (!changeMethods.has(method)) return;
    if (![verify.role, verify.name].every((value) => typeof value === "string" && value.trim()))
      return;
    return { kind, role: verify.role, name: verify.name, timeoutMs };
  }
  const index = verify.index === undefined ? args.target?.index : verify.index;
  if (!Number.isSafeInteger(index) || index < 0) return;
  if (kind === "changed") {
    if (verify.index === undefined || !changeMethods.has(method)) return;
    return { kind, index, timeoutMs };
  }
  if (kind === "scrolled") {
    if (
      method !== "scroll" ||
      args.target?.type !== "element" ||
      args.target.index !== verify.index ||
      !["up", "down", "left", "right"].includes(args.scroll_direction) ||
      !Number.isFinite(args.scroll_amount) ||
      args.scroll_amount <= 0
    )
      return;
    return { kind, index, timeoutMs, checkScroll: createScrollCheck(args.scroll_direction) };
  }
  if (kind === "checked") {
    if (method !== "left_click" || typeof verify.equals !== "boolean") return;
    return { kind, index, equals: verify.equals, timeoutMs };
  }
  if (!["set_value", "type", "paste"].includes(method)) return;
  const equals = verify.equals === undefined ? args.value : verify.equals;
  if (
    typeof equals !== "string" ||
    (method === "set_value" && (index !== args.target.index || equals !== args.value))
  )
    return;
  return { kind, index, equals, timeoutMs };
}

function uniqueRow(rows, expected) {
  if (typeof expected?.stable_id !== "string" || !expected.stable_id.trim() || !expected.role)
    return;
  let found;
  for (const row of rows) {
    if (row.stable_id !== expected.stable_id) continue;
    if (found || row.role !== expected.role) return;
    found = row;
  }
  return found;
}

function readableValue(row) {
  return (
    row.sensitive !== true &&
    !/password|secure|protected/iu.test(row.role) &&
    typeof row.value === "string"
  );
}

// Helper 1.0.9 即使输出增量文本也带完整的 elements 数组。仅根节点、断裂索引
// 或切换根对象都可能使控件暂时消失，不能把这类丢失算成操作结果。
function completeTree(rows, root) {
  if (
    !Array.isArray(rows) ||
    rows.length < 2 ||
    !root?.role ||
    rows[0]?.role !== root.role ||
    rows[0].parent_index !== root.parent_index ||
    rows[0].stable_id !== root.stable_id
  )
    return false;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.index !== i) return false;
    const parent = rows[i].parent_index;
    if (
      (root.parent_index !== undefined || parent !== undefined) &&
      (i === 0 ? parent !== null : !Number.isSafeInteger(parent) || parent < 0 || parent >= i)
    )
      return false;
  }
  return true;
}

function checkDisappearance(goal, rows, initial) {
  const matches = rows.filter((row) => row.role === goal.role && row.name === goal.name);
  if (matches.length > 1) return "ambiguous";
  if (initial) {
    if (!matches.length || matches[0].visible !== true) return "not_visible";
    if (!uniqueRow(rows, matches[0])) return "target_changed";
    goal.stableId = matches[0].stable_id;
    return;
  }
  if (matches.length) {
    if (matches[0].stable_id !== goal.stableId || !uniqueRow(rows, matches[0]))
      return "target_changed";
    return;
  }
  return rows.some((row) => row.stable_id === goal.stableId) ? "target_changed" : "disappeared";
}

function checkCondition(goal, original, rows, initial, method) {
  if (goal.kind === "disappears") return checkDisappearance(goal, rows, initial);
  if (goal.kind === "appears") {
    const hits = rows.filter(
      (row) => row.visible === true && row.role === goal.role && row.name === goal.name,
    );
    if (!hits.length) return;
    if (initial) return "already_visible";
    return hits.length === 1 ? "appeared" : "ambiguous";
  }
  const row = uniqueRow(rows, original);
  if (!row || (initial && row.index !== goal.index)) return "target_changed";
  if (goal.kind === "scrolled") return goal.checkScroll(row, rows, initial ? original : undefined);
  if (goal.kind === "changed") {
    if (!readableValue(row) || row.visible !== true) return "unreadable";
    if (row.name !== original.name) return "target_changed";
    if (initial) {
      if (!readableValue(original) || original.value !== row.value) return "value_already_changed";
      goal.previousValue = row.value;
      return;
    }
    return row.value !== goal.previousValue ? "value_changed" : undefined;
  }
  if (goal.kind === "value") {
    if (!readableValue(row)) return "unreadable";
    // UIA 经常同时标记容器和输入框为 focused。可编辑目标只能有一个，
    // 另一个聚焦编辑框即使在回读时才出现，也不能让这次输入得到成功结论。
    if (
      method !== "set_value" &&
      (row.focused !== true ||
        row.editable !== true ||
        rows.some((other) => other !== row && other.editable && other.focused))
    )
      return "focus_changed";
  } else if (typeof row.checked !== "boolean") return "unreadable";
  if (row[goal.kind] !== goal.equals) return;
  if (initial) return "already_satisfied";
  return goal.kind === "checked" ? "checked_matched" : "value_matched";
}

// 树刷新可能耗尽原生读取预算。SDK 自己的确认预算到期或接管后，不再接受迟到证据。
async function withinReadBudget(read, deadline, signal) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error("timeout");
  signal.throwIfAborted();
  let timeout, abort;
  try {
    const interrupted = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("timeout")), Math.ceil(remaining));
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    const result = await Promise.race([read(), interrupted]);
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error("timeout");
    return result;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export function createActionVerification({ read, write, emit, guard }) {
  let active;
  let inFlight = 0;
  let retries = new AbortController();

  async function verify(binding, method, args, options) {
    const start = performance.now();
    let observations = 0,
      dispatch = "not_sent";
    function done(reason) {
      const confirmed = dispatch === "sent" && confirmedReasons.has(reason);
      const status = confirmed
        ? "confirmed"
        : dispatch === "not_sent"
          ? "not_executed"
          : "unconfirmed";
      if (status === "unconfirmed") binding.needsObservation = true;
      const out = {
        type: "lcode_cua_outcome",
        status,
        reason,
        dispatch,
        retryable: false,
        observations,
        elapsedMs: Math.round(performance.now() - start),
      };
      emit(out);
      return out;
    }
    if (active || inFlight) return done("busy");
    if (binding.needsObservation || binding.contextInvalid) return done("observe_first");
    const goal = parseGoal(options.verify, method, args);
    if (!goal) return done("invalid_condition");
    const { pid, window_id } = binding.observedRef ?? {};
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(window_id) || window_id < 0)
      return done("window_unavailable");
    if (
      (binding.appRef.pid !== undefined && binding.appRef.pid !== pid) ||
      (binding.appRef.window_id !== undefined && binding.appRef.window_id !== window_id)
    )
      return done("window_changed");
    const app_ref = { pid, window_id };
    // 先验证展示给模型的编号。旧基线若有重复下标，仅校验新树会让 find
    // 悄悄采用第一项，无法确定用户想观察哪个控件。
    const requiresTree = ["disappears", "changed", "scrolled"].includes(goal.kind);
    const root = binding.elements?.[0];
    if (requiresTree && !completeTree(binding.elements, root)) return done("unreadable");
    const original = binding.elements?.find((row) => row.index === goal.index);
    if (goal.index !== undefined && !uniqueRow(binding.elements ?? [], original))
      return done("target_changed");

    active = new AbortController();
    const { signal } = active;
    const observationsSeen = new Set([binding.stateId]);
    async function inspect(initial, deadline) {
      const state = await withinReadBudget(
        () => {
          observations++;
          return read(app_ref);
        },
        deadline,
        signal,
      );
      if (
        state.app.pid !== pid ||
        state.window.window_id !== window_id ||
        state.window.window_id_fallback
      )
        return "window_changed";
      if (
        state.tree_unavailable_reason ||
        (state.tree_complete !== undefined && state.tree_complete !== true) ||
        state.tree_truncated ||
        (requiresTree && !completeTree(state.elements, root)) ||
        typeof state.state_id !== "string" ||
        !state.state_id ||
        observationsSeen.has(state.state_id)
      )
        return "unreadable";
      observationsSeen.add(state.state_id);
      const blocked = guard?.(binding, method, args, state, initial);
      if (blocked) {
        binding.contextInvalid = true;
        return blocked;
      }
      return checkCondition(goal, original, state.elements, initial, method);
    }
    try {
      const before = await inspect(true, start + goal.timeoutMs);
      if (signal.aborted) return done("cancelled");
      if (before) return done(before);
      // 单次写入不复用冷启动重试循环。若在响应前断连，只能标记为可能已送达。
      dispatch = "possibly_sent";
      // 文字目标已在前一步核验，传给 Helper 再做一次控件身份校验，避免转向当前焦点。
      const receipt = await write(method, {
        ...args,
        app_ref,
        ...(method === "type" || method === "paste"
          ? { target: { type: "element", index: goal.index } }
          : {}),
      });
      dispatch = receipt.dispatch;
      if (signal.aborted) return done("cancelled");
      if (receipt.reason) return done(receipt.reason);
      if (dispatch !== "sent")
        return done(dispatch === "not_sent" ? "rejected" : "dispatch_uncertain");
      const deadline = performance.now() + goal.timeoutMs;
      for (let pause = 60; ; pause = Math.min(400, pause * 2)) {
        const verdict = await inspect(false, deadline);
        if (signal.aborted) return done("cancelled");
        if (verdict) return done(verdict);
        const remaining = deadline - performance.now();
        if (remaining <= 0) return done("timeout");
        await delay(Math.min(pause, Math.ceil(remaining)), undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted || error?.name === "AbortError") return done("cancelled");
      if (error?.message === "timeout" || error?.code === "TIMEOUT") return done("timeout");
      if (["PERMISSION_DENIED", "NOT_AUTHORIZED"].includes(error?.code))
        return done("permission_denied");
      return done(dispatch === "possibly_sent" ? "dispatch_uncertain" : "observation_failed");
    } finally {
      active = undefined;
    }
  }

  return {
    verify,
    async ordinary(method, operation) {
      if (method === "stop_computer_control") {
        active?.abort();
        retries.abort();
        retries = new AbortController();
      } else if (active)
        throw new Error("Computer Use verification in progress. Await the current outcome.");
      inFlight++;
      try {
        return await operation(retries.signal);
      } finally {
        inFlight--;
      }
    },
  };
}
