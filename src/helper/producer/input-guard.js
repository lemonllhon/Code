import { browserTabSignature } from "./browser-tab-guard.js";
import { producerError } from "./producer-errors.js";
import { checkActive } from "./producer-control.js";
import {
  captureElementTree,
  canonicalAppRef,
  containsDesktopPoint,
  sameBackgroundControl,
  sameObservedElement,
  sameWindowGeometry,
} from "./producer-tree.js";

function stale() {
  throw producerError("STALE_STATE", "Window controls or visible dialogs changed. Observe again.", {
    retry: "reobserve",
  });
}

function focusChanged() {
  throw producerError("FOREGROUND_REQUIRED", "Keyboard focus changed before input");
}

function isPopup(row) {
  return row.visible && row.popup === true;
}

export function overlayBaseline(tree) {
  // 帧和刷新后的可访问性树可能不是同一代。只保留可见区域的定位证据，不保留输入值。
  const entries = [],
    regions = [];
  for (const { row, path } of tree.entries) {
    if (!row.visible || (!isPopup(row) && (!row.depth || !row.bounds))) continue;
    const { role, stable_id, name, bounds, sensitive, popup, visible } = row;
    const entry = { path, row: { role, stable_id, name, bounds, sensitive, popup, visible } };
    if (isPopup(row)) entries.push(entry);
    if (row.depth && row.bounds) regions.push(entry);
  }
  return { complete: tree.complete, entries, regions };
}

function checkRasterHit(target, tree) {
  const hit = ({ row }) => containsDesktopPoint(row.bounds, target.nativeTarget);
  const original = target.frame.guard.regions.filter(hit);
  const live = tree.entries.filter((entry) => entry.row.depth && entry.row.visible && hit(entry));
  if (original.length !== live.length) stale();
  for (let i = 0; i < original.length; i++) {
    const a = original[i],
      b = live[i];
    if (
      a.path !== b.path ||
      a.row.role !== b.row.role ||
      a.row.name !== b.row.name ||
      a.row.stable_id !== b.row.stable_id ||
      a.row.sensitive !== b.row.sensitive ||
      !sameWindowGeometry(a.row.bounds, b.row.bounds)
    )
      stale();
  }
}

export function checkWindowForInput(resolved) {
  if (resolved.siblingForeground) focusChanged();
}

// 独立顶层对话框由窗口列表判断，同窗弹层必须和已展示的树比对。静默读取不能授权新弹窗。
export function checkOverlays(baseline, tree) {
  if (baseline?.complete && !tree.complete) stale();
  const before = baseline?.entries.filter(({ row }) => isPopup(row)) ?? [];
  const current = tree.entries.filter(({ row }) => isPopup(row));
  if (current.length !== before.length) stale();
  for (let i = 0; i < current.length; i++) {
    const a = before[i],
      b = current[i];
    if (
      a.path !== b.path ||
      a.row.stable_id !== b.row.stable_id ||
      a.row.name !== b.row.name ||
      a.row.role !== b.row.role ||
      a.row.sensitive ||
      b.row.sensitive ||
      (!a.row.stable_id && a.handle !== b.handle && !sameWindowGeometry(a.row.bounds, b.row.bounds))
    )
      stale();
  }
}

function liveTarget(target, tree) {
  if (tree.treeUnavailable) stale();
  const entry = target.entry;
  const current = tree.entries[entry.row.index];
  if (
    !current ||
    !current.row.visible ||
    current.row.role !== entry.row.role ||
    current.row.stable_id !== entry.row.stable_id ||
    current.row.name !== entry.row.name ||
    current.row.sensitive !== entry.row.sensitive ||
    (entry.row.enabled && !current.row.enabled) ||
    (target.tabSignature
      ? target.tabSignature !==
        browserTabSignature(
          tree,
          entry.row.index,
          target.snapshot.app,
          target.snapshot.window,
          target.backgroundTab,
        )
      : target.compareTree
        ? !sameBackgroundControl(target.snapshot, tree, entry.row.index)
        : !sameObservedElement(entry, current, target.snapshot.entries, tree.entries))
  )
    stale();
  // 按钮和菜单项可在虚拟列表中复用。相同名称与稳定 ID 仍需核对实际路径。
  if (
    current.path !== entry.path ||
    (entry.row.bounds &&
      current.row.bounds &&
      !sameWindowGeometry(entry.row.bounds, current.row.bounds))
  )
    stale();
  return current;
}

// SDK 的静默预读与原生执行之间仍可能发生用户编辑。最终树必须与展示树和预读树
// 保持相同的身份、可写性和原值，避免旧编号覆盖另一份内容。原值不写入错误或日志。
function checkSemanticControl(action, shown, target, tree, fresh) {
  const observed = shown?.entries[target.entry.row.index]?.row;
  if (!shown?.complete || !target.snapshot.complete || !tree.complete || !observed) stale();
  for (const row of [observed, target.entry.row, fresh.row]) {
    if (
      !row.visible ||
      !row.enabled ||
      row.sensitive ||
      /password|secure|protected/iu.test(row.role)
    )
      stale();
    if (action === "type" || action === "set_value") {
      if (!row.editable || row.value !== observed.value) stale();
      if (action === "set_value" && typeof row.value !== "string") stale();
    }
    if (action !== "type" && !row.actions.includes(action)) stale();
  }
}

function checkSemanticWindow(current, before) {
  const app = current.app.record;
  const win = current.window.record;
  if (
    !before?.window.onscreen ||
    !win.onscreen ||
    win.title !== before.window.title ||
    app.name !== before.app.name ||
    app.bundle_id !== before.app.bundle_id ||
    app.active !== before.app.active ||
    win.focused !== before.window.focused
  )
    stale();
}

export function checkFocus(before, current) {
  const expected = before?.field;
  const actual = current.field;
  if (!expected && !actual) return;
  if (
    !expected ||
    !actual ||
    expected.row.role !== actual.row.role ||
    expected.row.stable_id !== actual.row.stable_id ||
    expected.row.sensitive !== actual.row.sensitive ||
    // 应用会复用原按钮切换为其他动作，句柄和位置未变也不能把回车交给新动作。
    expected.row.editable !== actual.row.editable ||
    (!expected.row.editable && expected.row.name !== actual.row.name) ||
    (expected.row.visible && !actual.row.visible) ||
    (expected.row.enabled && !actual.row.enabled) ||
    expected.path !== actual.path ||
    !(
      sameObservedElement(expected, actual, before.entries, current.entries) ||
      (!expected.row.stable_id && sameWindowGeometry(expected.row.bounds, actual.row.bounds))
    )
  )
    focusChanged();
}

export function createInputGuard({
  snapshots,
  baselines,
  maxElements,
  resolveAppAndWindow,
  verifyStillForeground,
  keyboardFocus,
}) {
  return async function verifyInput(
    context,
    resolved,
    { targets = [], semantic = false, keyboard = false, semanticAction } = {},
  ) {
    checkActive(context);
    const frame = targets.find((target) => target.frame)?.frame;
    const key = resolved.targetKey;
    const tabTarget = targets.find((target) => target.tabSignature);
    const strictAction = !tabTarget && semanticAction && semanticAction !== "select_text";
    const baseline = frame?.guard ?? baselines.get(context.key)?.get(key);
    const revalidate = async () => {
      const current =
        semantic && !context.requireForeground && (!tabTarget || tabTarget.backgroundTab)
          ? await resolveAppAndWindow(canonicalAppRef(resolved.app.record, resolved.window.record))
          : await verifyStillForeground(context, resolved, frame);
      checkActive(context);
      checkWindowForInput(current);
      if (
        tabTarget &&
        (current.siblingPopup ||
          current.app.record.name !== tabTarget.snapshot.app.name ||
          !current.window.record.onscreen ||
          current.window.record.title !== tabTarget.snapshot.window.title ||
          !sameWindowGeometry(current.window.record.bounds, tabTarget.snapshot.window.bounds))
      )
        stale();
      if (!current.windowIdentityStable || key !== current.targetKey) stale();
      if (strictAction || tabTarget?.backgroundTab) {
        checkSemanticWindow(current, baseline);
        checkSemanticWindow(current, targets[0].snapshot);
      }
      if (
        semantic &&
        targets.some((target) => target.snapshot.window.focused && !current.window.record.focused)
      )
        focusChanged();
      return current;
    };
    const current = await revalidate();
    const tree = await captureElementTree(current.window.handle, maxElements, context);
    checkActive(context);
    // 标签签名在展示、预读、临发三棵树上逐次拒绝所有真实弹窗。通用弹窗比对会把
    // 无坐标、重建了句柄的空工具栏播报当成新弹窗，仅普通动作继续使用通用比对。
    if (!tabTarget) checkOverlays(baseline, tree);
    for (const target of targets) {
      if (target.snapshot !== snapshots.get(context.key)?.get(key)) stale();
      if (target.kind === "element") {
        const fresh = liveTarget(target, tree);
        if (strictAction) checkSemanticControl(semanticAction, baseline, target, tree, fresh);
        target.nativeTarget = fresh.handle;
      } else checkRasterHit(target, tree);
    }
    if (keyboard) {
      const focus = { field: keyboardFocus(tree.entries), entries: tree.entries };
      // 一条指令内初始化模拟器、重复和组合键都可能发生同窗焦点漂移。
      if (!context.keyboardAnchor && baseline) {
        context.keyboardAnchor = {
          field: keyboardFocus(baseline.entries),
          entries: baseline.entries,
        };
      }
      if (context.keyboardAnchor) checkFocus(context.keyboardAnchor, focus);
      else context.keyboardAnchor = focus;
    }
    await revalidate();
    // 最后一次异步窗口复核期间也可能关闭会话或换代，不能继续用旧编号派发。
    if (targets.some((target) => target.snapshot !== snapshots.get(context.key)?.get(key))) stale();
    checkActive(context);
  };
}
