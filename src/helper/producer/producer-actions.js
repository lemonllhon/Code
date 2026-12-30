import { setImmediate as yieldToBroker } from "node:timers/promises";
import {
  actionDelay,
  checkActive,
  invokeAction,
  releasePressedInputs,
} from "./producer-control.js";
import { executeMotionPath } from "../motion-profile.js";
import { mapXa11yError, producerError } from "./producer-errors.js";

export function createProducerActions({
  inputSim,
  observer,
  discovery,
  motion,
  delay,
  pasteAdapter,
}) {
  const { getAppState, snapshotFor, resolveTarget, ensureForeground } = observer;
  const { resolveAppAndWindow } = discovery;
  let lastPointerPoint;

  async function moveAlongConfiguredPath(context, sim, from, to) {
    await executeMotionPath(
      {
        async moveTo(point) {
          checkActive(context);
          await sim.moveTo(point);
          context.sent = true;
          lastPointerPoint = [point[0], point[1]];
        },
      },
      from,
      to,
      { ...motion, sleep: (ms) => actionDelay(context, ms, delay) },
    );
  }

  async function prepareCoordinatePointer(context, sim, target, forceUnknownMove = false) {
    // 异步初始化模拟器时也可能失焦，不能点击用户刚切换到的窗口。
    await observer.verifyInput(context, target.resolved, { targets: [target] });
    if (target.kind !== "coordinate") {
      lastPointerPoint = undefined;
      return;
    }
    const destination = [target.nativeTarget[0], target.nativeTarget[1]];
    if (motion.profile !== "smooth" || (!lastPointerPoint && !forceUnknownMove)) return;
    if (lastPointerPoint) {
      await moveAlongConfiguredPath(context, sim, lastPointerPoint, destination);
    } else {
      checkActive(context);
      await sim.moveTo(destination);
      context.sent = true;
      lastPointerPoint = destination;
    }
    // 移动期间切换显示器或缩放会改变目标。移动已发生时保留部分派发状态，
    // 按下鼠标或滚动之前再次复核窗口与捕获时的原始几何，不抢回前台。
    await observer.verifyInput(context, target.resolved, { targets: [target] });
  }

  function rememberCoordinateTarget(target) {
    lastPointerPoint =
      target.kind === "coordinate" ? [target.nativeTarget[0], target.nativeTarget[1]] : undefined;
  }

  async function completeAction(params, context, targetResolution) {
    checkActive(context);
    if (params.returnState === "none") return { action_sent: true };
    const appRef = params.appRef ?? targetResolution?.snapshot.appRef;
    if (!appRef || Object.keys(appRef).length === 0) {
      throw producerError("INVALID_APP", "return_state requires an app reference", {
        actionSent: true,
        retry: "reobserve",
      });
    }
    let state;
    try {
      state = await getAppState(
        {
          appRef,
          includeScreenshot: false,
          disableDiffing: params.returnState === "full",
          treeShownToModel: true,
        },
        context,
      );
    } catch (error) {
      // 动作已经完成后，随调用返回的观察失败不能把 actionSent 重新写成 false。
      const mapped = mapXa11yError(error, "INTERNAL", true);
      mapped.actionSent = true;
      mapped.retry = "reobserve";
      throw mapped;
    }
    return { action_sent: true, state };
  }

  async function click(params, context) {
    const target = await resolveTarget(params.target, params.appRef, context);
    const canPress =
      target.kind === "element" &&
      params.mouseButton === "left" &&
      params.clickCount === 1 &&
      params.modifiers.length === 0 &&
      target.entry.row.actions.includes("press");
    if (params.strategy === "a11y" || (params.strategy === "auto" && canPress)) {
      if (!canPress)
        throw producerError("ACTION_UNAVAILABLE", "element has no compatible press action");
      await observer.verifyInput(context, target.resolved, { targets: [target], semantic: true });
      await invokeAction(context, () => target.nativeTarget.press(), "ACTION_UNAVAILABLE");
    } else {
      await ensureForeground(context, target.resolved, target.frame);
      const sim = await inputSim();
      await invokeAction(context, async () => {
        await prepareCoordinatePointer(context, sim, target);
        checkActive(context);
        await sim.click(target.nativeTarget, {
          button: params.mouseButton,
          count: params.clickCount,
          held: params.modifiers,
        });
        rememberCoordinateTarget(target);
      });
    }
    return completeAction(params, context, target);
  }

  async function drag(params, context) {
    const from = await resolveTarget(params.fromTarget, params.appRef, context);
    const to = await resolveTarget(params.toTarget, params.appRef, context);
    if (from.snapshot.stateId !== to.snapshot.stateId) {
      throw producerError("STALE_STATE", "drag endpoints belong to different snapshots", {
        retry: "reobserve",
      });
    }
    await ensureForeground(context, to.resolved, from.frame ?? to.frame);
    const sim = await inputSim();
    await invokeAction(context, async () => {
      if (motion.profile !== "smooth" || from.kind !== "coordinate" || to.kind !== "coordinate") {
        await observer.verifyInput(context, to.resolved, { targets: [from, to] });
        await sim.drag(from.nativeTarget, to.nativeTarget, { held: params.modifiers });
        rememberCoordinateTarget(to);
        return;
      }
      // Bug 根因：轨迹模块此前没有任何产品调用点，打包后的 Helper 永远只走 xa11y 默认拖拽。
      // 坐标拖拽在同一 inputSim owner 内显式按下/移动/释放，异常时也必须释放按键和鼠标。
      await prepareCoordinatePointer(context, sim, from, true);
      const held = [];
      let mousePressed = false;
      try {
        for (const modifier of params.modifiers) {
          await observer.verifyInput(context, from.resolved, { targets: [from, to] });
          checkActive(context);
          await sim.keyDown(modifier);
          context.sent = true;
          held.push(modifier);
        }
        // 修饰键循环为空时也要复核终点，否则移动到起点后浮现的其他控件会接收拖放。
        await observer.verifyInput(context, from.resolved, { targets: [from, to] });
        checkActive(context);
        await sim.mouseDown("left");
        context.sent = true;
        mousePressed = true;
        await moveAlongConfiguredPath(context, sim, from.nativeTarget, to.nativeTarget);
      } finally {
        await releasePressedInputs(sim, held, mousePressed);
      }
      rememberCoordinateTarget(to);
    });
    return completeAction(params, context, from);
  }

  function scrollDelta(target, direction, amount) {
    const bounds = target.snapshot.window.bounds;
    if (!Array.isArray(bounds)) {
      throw producerError("ACTION_UNAVAILABLE", "window bounds are unavailable for page scrolling");
    }
    const distance = Math.round(
      (direction === "up" || direction === "down" ? bounds[3] : bounds[2]) * amount,
    );
    if (direction === "up") return [0, -distance];
    if (direction === "down") return [0, distance];
    if (direction === "left") return [-distance, 0];
    return [distance, 0];
  }

  async function scroll(params, context) {
    const target = await resolveTarget(params.target, params.appRef, context);
    const action = `scroll_${params.direction}`;
    const canUseSemantic = target.kind === "element" && target.entry.row.actions.includes(action);
    if (params.strategy === "a11y" || (params.strategy === "auto" && canUseSemantic)) {
      if (!canUseSemantic) {
        throw producerError("ACTION_UNAVAILABLE", `element does not advertise ${action}`);
      }
      for (let count = 0; count < Math.ceil(params.amount); count += 1) {
        if (count) await yieldToBroker();
        await observer.verifyInput(context, target.resolved, { targets: [target], semantic: true });
        await invokeAction(
          context,
          () => target.nativeTarget.performAction(action),
          "ACTION_UNAVAILABLE",
        );
      }
    } else if (params.amount > 0) {
      await ensureForeground(context, target.resolved, target.frame);
      const [dx, dy] = scrollDelta(target, params.direction, params.amount);
      const sim = await inputSim();
      await invokeAction(context, async () => {
        await prepareCoordinatePointer(context, sim, target);
        checkActive(context);
        await sim.scroll(target.nativeTarget, dx, dy);
        rememberCoordinateTarget(target);
      });
    }
    return completeAction(params, context, target);
  }

  async function typeText(params, context) {
    let target;
    if (params.target) target = await resolveTarget(params.target, params.appRef, context);
    const canUseSemantic =
      target?.kind === "element" && typeof target.nativeTarget.typeText === "function";
    if (params.strategy === "a11y" || (params.strategy === "auto" && canUseSemantic)) {
      if (!canUseSemantic)
        throw producerError(
          "ACTION_UNAVAILABLE",
          "type requires an element target for a11y strategy",
        );
      await observer.verifyInput(context, target.resolved, {
        targets: [target],
        semantic: true,
        keyboard: target.entry.row.focused,
      });
      await invokeAction(
        context,
        () => target.nativeTarget.typeText(params.text),
        "ACTION_UNAVAILABLE",
      );
    } else {
      let resolved = target?.resolved;
      if (!resolved && params.appRef) resolved = await resolveAppAndWindow(params.appRef);
      if (!resolved) throw producerError("INVALID_APP", "event typing requires app_ref or target");
      await ensureForeground(context, resolved, target?.frame);
      if (!target) await observer.verifyInput(context, resolved, { keyboard: true });
      const sim = await inputSim();
      if (target) {
        if (target.kind === "element") {
          await observer.verifyInput(context, resolved, { targets: [target] });
          await invokeAction(context, () => target.nativeTarget.focus(), "ACTION_UNAVAILABLE");
        } else {
          await invokeAction(context, async () => {
            await prepareCoordinatePointer(context, sim, target);
            checkActive(context);
            await sim.click(target.nativeTarget);
            rememberCoordinateTarget(target);
          });
        }
      }
      // 等待模拟器、聚焦或点击期间，前台窗口及控件都可能改变，必须在键入前重验。
      await observer.verifyTypingTarget(context, resolved, target);
      await invokeAction(context, () => sim.typeText(params.text));
    }
    return completeAction(params, context, target);
  }

  async function semanticElementAction(params, context, action) {
    if (params.target.type !== "element") {
      throw producerError("ACTION_UNAVAILABLE", `${action} requires an element target`);
    }
    const target = await resolveTarget(params.target, params.appRef, context);
    if (params.strategy === "event") {
      throw producerError("ACTION_UNAVAILABLE", `${action} has no event fallback`);
    }
    await observer.verifyInput(context, target.resolved, { targets: [target], semantic: true });
    if (action === "set_value") {
      await invokeAction(context, () => target.nativeTarget.setValue(params.value), "NOT_SETTABLE");
    } else if (action === "select_text") {
      const value = target.entry.row.value;
      if (params.textRange === undefined && value === null) {
        throw producerError("NOT_SELECTABLE", "element has no text value");
      }
      const [start, length] = params.textRange ?? [0, value.length];
      await invokeAction(
        context,
        () => target.nativeTarget.selectText(start, start + length),
        "NOT_SELECTABLE",
      );
    }
    return completeAction(params, context, target);
  }

  async function key(params, context) {
    if (params.strategy === "a11y") {
      throw producerError("ACTION_UNAVAILABLE", "key has no generic accessibility action");
    }
    let resolved;
    let targetResolution;
    if (params.appRef) resolved = await resolveAppAndWindow(params.appRef);
    else {
      targetResolution = await snapshotFor(undefined, context);
      resolved = targetResolution.resolved;
    }
    await ensureForeground(context, resolved);
    await observer.verifyInput(context, resolved, { keyboard: true });
    const sim = await inputSim();
    for (let count = 0; count < params.repeat; count += 1) {
      // 重复输入之间允许 Broker 收到停止请求。失焦即结束，不能自动重新夺回焦点。
      if (count) await yieldToBroker();
      await observer.verifyInput(context, resolved, { keyboard: true });
      if (params.holdSeconds > 0) {
        const pressed = [];
        try {
          for (const held of params.chord.held) {
            await invokeAction(context, () => sim.keyDown(held));
            pressed.push(held);
            // 组合键先按修饰键，再遇到窗口切换时必须经 finally 释放，不能继续派发。
            await observer.verifyInput(context, resolved, { keyboard: true });
          }
          await invokeAction(context, () => sim.keyDown(params.chord.key));
          pressed.push(params.chord.key);
          await actionDelay(context, params.holdSeconds * 1000, delay);
        } catch (error) {
          throw mapXa11yError(error, "INTERNAL", true);
        } finally {
          await releasePressedInputs(sim, pressed);
        }
      } else if (params.chord.held.length > 0) {
        await invokeAction(context, () => sim.chord(params.chord.key, params.chord.held));
      } else {
        await invokeAction(context, () => sim.press(params.chord.key));
      }
    }
    return completeAction(params, context, targetResolution);
  }

  async function paste(params, context) {
    if (typeof pasteAdapter !== "function") {
      throw producerError("HELPER_UNAVAILABLE", "Helper clipboard paste adapter is unavailable");
    }
    let resolved;
    let targetResolution;
    if (params.target) {
      targetResolution = await resolveTarget(params.target, params.appRef, context);
      resolved = targetResolution.resolved;
    } else if (params.appRef) resolved = await resolveAppAndWindow(params.appRef);
    else {
      targetResolution = await snapshotFor(undefined, context);
      resolved = targetResolution.resolved;
    }
    // 指定控件的粘贴只能发往当前已聚焦的目标，不能为了通过检查再切回原窗口。
    if (!params.target) await ensureForeground(context, resolved);
    const focus = await observer.bindPasteFocus(context, resolved, targetResolution);
    await invokeAction(
      context,
      () =>
        pasteAdapter({
          text: params.text,
          format: params.format,
          context: context.raw,
          signal: context.signal,
          checkActive: focus.checkActive,
          readFocus: focus.readFocus,
        }),
      "INTERNAL",
    );
    return completeAction(params, context, targetResolution);
  }

  async function performAction(params, context) {
    if (params.target.type !== "element") {
      throw producerError("ACTION_UNAVAILABLE", "perform_action requires an element target");
    }
    const target = await resolveTarget(params.target, params.appRef, context);
    if (!target.entry.row.actions.includes(params.action)) {
      throw producerError("ACTION_UNAVAILABLE", "element does not advertise the requested action");
    }
    await observer.verifyInput(context, target.resolved, { targets: [target], semantic: true });
    await invokeAction(
      context,
      () => target.nativeTarget.performAction(params.action),
      "ACTION_UNAVAILABLE",
    );
    return completeAction(params, context, target);
  }

  return {
    click,
    drag,
    scroll,
    typeText,
    semanticElementAction,
    key,
    paste,
    performAction,
  };
}
