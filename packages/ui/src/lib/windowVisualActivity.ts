export interface WindowVisualActivityState {
  readonly hidden: boolean;
  readonly blurred: boolean;
  readonly active: boolean;
}

export interface WindowVisualActivityDocument {
  readonly hidden: boolean;
  hasFocus?: () => boolean;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

export interface WindowVisualActivityWindow {
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: EventListenerOptions | boolean,
  ) => void;
}

type WindowVisualActivityListener = (state: WindowVisualActivityState) => void;

interface RegistryEntry {
  state: WindowVisualActivityState;
  listeners: Set<WindowVisualActivityListener>;
  dispose: () => void;
}

const registryByDocument = new WeakMap<WindowVisualActivityDocument, RegistryEntry>();

function buildState(hidden: boolean, blurred: boolean): WindowVisualActivityState {
  return {
    hidden,
    blurred,
    active: !hidden && !blurred,
  };
}

function readInitialState(
  doc: WindowVisualActivityDocument | null | undefined,
): WindowVisualActivityState {
  // 初始绝不读取 !doc.hasFocus()，避免 showInactive() 启动窗口或无头自动化测试被误暂停。
  const hidden = Boolean(doc?.hidden);
  return buildState(hidden, false);
}

export function getWindowVisualActivity(
  doc: WindowVisualActivityDocument | null | undefined,
): WindowVisualActivityState {
  if (!doc) {
    return buildState(false, false);
  }
  const existing = registryByDocument.get(doc);
  if (existing) {
    return existing.state;
  }
  return readInitialState(doc);
}

/**
 * 单一浏览器视觉活跃度所有者：按 Document 引用计数维护唯一一组 visibility/focus 监听器，
 * 避免每个秒表、壁纸和特效组件重复挂全局事件，并统一修复“失焦后经锁屏/遮挡恢复可见却仍无焦点”的误唤醒问题。
 */
export function subscribeWindowVisualActivity(
  doc: WindowVisualActivityDocument | null | undefined,
  win: WindowVisualActivityWindow | null | undefined,
  listener: WindowVisualActivityListener,
): () => void {
  if (!doc || !win) {
    return () => {};
  }

  let entry = registryByDocument.get(doc);
  if (!entry) {
    let state = readInitialState(doc);
    const listeners = new Set<WindowVisualActivityListener>();

    const commit = (hidden: boolean, blurred: boolean) => {
      if (state.hidden === hidden && state.blurred === blurred) {
        return;
      }
      state = buildState(hidden, blurred);
      if (entry) {
        entry.state = state;
      }
      for (const callback of listeners) {
        callback(state);
      }
    };

    const handleVisibilityChange = () => {
      const hidden = Boolean(doc.hidden);
      // 根因：原逻辑在 !doc.hidden 时无条件将 blurred 置回 false，
      // 导致“先切去别的软件（blurred）→ 锁屏/遮挡（hidden）→ 解锁但焦点仍在其他应用”时误重启后台特效与壁纸。
      // 修复依据：恢复可见时仅在 doc.hasFocus() 为真时解除 blurred；
      // 若窗口原本从未 blur（如 showInactive() 后最小化恢复），blurred 保持 false 照常恢复。
      const nextBlurred =
        !hidden && typeof doc.hasFocus === "function" && doc.hasFocus() ? false : state.blurred;
      commit(hidden, nextBlurred);
    };
    const handleBlur = () => {
      commit(Boolean(doc.hidden), true);
    };
    const handleFocus = () => {
      commit(Boolean(doc.hidden), false);
    };

    doc.addEventListener("visibilitychange", handleVisibilityChange);
    win.addEventListener("blur", handleBlur);
    win.addEventListener("focus", handleFocus);
    win.addEventListener("pointerdown", handleFocus, { capture: true, passive: true });
    win.addEventListener("keydown", handleFocus, { capture: true, passive: true });

    const dispose = () => {
      doc.removeEventListener("visibilitychange", handleVisibilityChange);
      win.removeEventListener("blur", handleBlur);
      win.removeEventListener("focus", handleFocus);
      win.removeEventListener("pointerdown", handleFocus, { capture: true });
      win.removeEventListener("keydown", handleFocus, { capture: true });
      registryByDocument.delete(doc);
    };

    entry = { state, listeners, dispose };
    registryByDocument.set(doc, entry);
  }

  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      entry.dispose();
    }
  };
}
