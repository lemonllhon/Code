import assert from "node:assert/strict";
import test from "node:test";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
  type WindowVisualActivityDocument,
  type WindowVisualActivityState,
  type WindowVisualActivityWindow,
} from "./windowVisualActivity.js";

function createFakeEnvironment(options?: { hidden?: boolean; focused?: boolean }) {
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const counts = {
    docAdd: 0,
    docRemove: 0,
    winAdd: 0,
    winRemove: 0,
  };
  let hidden = options?.hidden ?? false;
  let focused = options?.focused ?? true;

  const doc: WindowVisualActivityDocument & {
    setHidden: (next: boolean) => void;
    setFocused: (next: boolean) => void;
    dispatchVisibilityChange: () => void;
  } = {
    get hidden() {
      return hidden;
    },
    hasFocus: () => focused,
    addEventListener(type, listener) {
      counts.docAdd += 1;
      docTarget.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      counts.docRemove += 1;
      docTarget.removeEventListener(type, listener);
    },
    setHidden(next) {
      hidden = next;
    },
    setFocused(next) {
      focused = next;
    },
    dispatchVisibilityChange() {
      docTarget.dispatchEvent(new Event("visibilitychange"));
    },
  };

  const win: WindowVisualActivityWindow & {
    dispatch: (type: string) => void;
  } = {
    addEventListener(type, listener, opts) {
      counts.winAdd += 1;
      winTarget.addEventListener(type, listener, opts);
    },
    removeEventListener(type, listener, opts) {
      counts.winRemove += 1;
      winTarget.removeEventListener(type, listener, opts);
    },
    dispatch(type) {
      winTarget.dispatchEvent(new Event(type));
    },
  };

  return { doc, win, counts };
}

test("初始即使 hasFocus() 为 false 仍保持未失焦活跃态，兼容 showInactive() 与无头测试", () => {
  const { doc, win } = createFakeEnvironment({ hidden: false, focused: false });
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: false,
    active: true,
  });

  const events: WindowVisualActivityState[] = [];
  const unsubscribe = subscribeWindowVisualActivity(doc, win, (state) => events.push(state));

  // showInactive() 窗口从未触发过 blur：最小化后恢复可见应立即恢复活跃，不被 hasFocus()=false 卡住。
  doc.setHidden(true);
  doc.dispatchVisibilityChange();
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: true,
    blurred: false,
    active: false,
  });

  doc.setHidden(false);
  doc.dispatchVisibilityChange();
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: false,
    active: true,
  });
  assert.equal(events.length, 2);

  unsubscribe();
});

test("先切到其他应用失焦、再经隐藏恢复可见但仍无焦点时，必须维持失焦暂停直到真正激活", () => {
  const { doc, win } = createFakeEnvironment({ hidden: false, focused: true });
  const events: WindowVisualActivityState[] = [];
  const unsubscribe = subscribeWindowVisualActivity(doc, win, (state) => events.push(state));

  // 1. 切换到别的软件（blur）
  doc.setFocused(false);
  win.dispatch("blur");
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: true,
    active: false,
  });

  // 2. 锁屏或 Win+D 遮挡（hidden=true）
  doc.setHidden(true);
  doc.dispatchVisibilityChange();
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: true,
    blurred: true,
    active: false,
  });

  // 3. 解锁或取消遮挡，但焦点仍在其他软件（hidden=false, hasFocus=false）
  doc.setHidden(false);
  doc.dispatchVisibilityChange();
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: true,
    active: false,
  });

  // 4. 用户点击或按键回到窗口后立刻恢复活跃
  doc.setFocused(true);
  win.dispatch("pointerdown");
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: false,
    active: true,
  });

  // 5. 若经隐藏恢复可见且此时确实重新获得焦点（hasFocus=true），直接恢复活跃
  doc.setFocused(false);
  win.dispatch("blur");
  doc.setHidden(true);
  doc.dispatchVisibilityChange();
  doc.setHidden(false);
  doc.setFocused(true);
  doc.dispatchVisibilityChange();
  assert.deepEqual(getWindowVisualActivity(doc), {
    hidden: false,
    blurred: false,
    active: true,
  });

  // 6. keydown 也能解除失焦态
  doc.setFocused(false);
  win.dispatch("blur");
  assert.equal(getWindowVisualActivity(doc).active, false);
  win.dispatch("keydown");
  assert.equal(getWindowVisualActivity(doc).active, true);

  assert.ok(events.length >= 6);
  unsubscribe();
});

test("多订阅者共享单组监听器，全部取消订阅后完全释放", () => {
  const { doc, win, counts } = createFakeEnvironment();
  const seenA: WindowVisualActivityState[] = [];
  const seenB: WindowVisualActivityState[] = [];

  const unsubA = subscribeWindowVisualActivity(doc, win, (state) => seenA.push(state));
  const unsubB = subscribeWindowVisualActivity(doc, win, (state) => seenB.push(state));

  assert.equal(counts.docAdd, 1);
  assert.equal(counts.winAdd, 4);

  win.dispatch("blur");
  assert.equal(seenA.length, 1);
  assert.equal(seenB.length, 1);
  assert.equal(seenA[0]?.active, false);

  unsubA();
  assert.equal(counts.docRemove, 0);
  assert.equal(counts.winRemove, 0);

  win.dispatch("focus");
  assert.equal(seenA.length, 1);
  assert.equal(seenB.length, 2);
  assert.equal(seenB[1]?.active, true);

  unsubB();
  assert.equal(counts.docRemove, 1);
  assert.equal(counts.winRemove, 4);
});
