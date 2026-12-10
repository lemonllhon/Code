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

  async function invokeAction(work, fallbackCode = "INTERNAL") {
    try {
      await work();
    } catch (error) {
      throw mapXa11yError(error, fallbackCode, true);
    }
  }

  async function moveAlongConfiguredPath(sim, from, to) {
    await executeMotionPath(
      {
        async moveTo(point) {
          await sim.moveTo(point);
          lastPointerPoint = [point[0], point[1]];
        },
      },
      from,
      to,
      { ...motion, sleep: delay },
    );
  }

  async function prepareCoordinatePointer(sim, target, forceUnknownMove = false) {
    if (target.kind !== "coordinate") {
      lastPointerPoint = undefined;
      return;
    }
    const destination = [target.nativeTarget[0], target.nativeTarget[1]];
    if (motion.profile === "smooth" && lastPointerPoint) {
      await moveAlongConfiguredPath(sim, lastPointerPoint, destination);
    } else if (motion.profile === "smooth" && forceUnknownMove) {
      await sim.moveTo(destination);
      lastPointerPoint = destination;
    }
  }

  function rememberCoordinateTarget(target) {
    lastPointerPoint =
      target.kind === "coordinate" ? [target.nativeTarget[0], target.nativeTarget[1]] : undefined;
  }

  async function completeAction(params, context, targetResolution) {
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
      await invokeAction(() => target.nativeTarget.press(), "ACTION_UNAVAILABLE");
    } else {
      await ensureForeground(target.resolved, target.frame);
      const sim = await inputSim();
      await invokeAction(async () => {
        await prepareCoordinatePointer(sim, target);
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
    await ensureForeground(to.resolved, from.frame ?? to.frame);
    const sim = await inputSim();
    await invokeAction(async () => {
      if (motion.profile !== "smooth" || from.kind !== "coordinate" || to.kind !== "coordinate") {
        await sim.drag(from.nativeTarget, to.nativeTarget, { held: params.modifiers });
        rememberCoordinateTarget(to);
        return;
      }
      // Bug 根因：轨迹模块此前没有任何产品调用点，打包后的 Helper 永远只走 xa11y 默认拖拽。
      // 坐标拖拽在同一 inputSim owner 内显式按下/移动/释放，异常时也必须释放按键和鼠标。
      await prepareCoordinatePointer(sim, from, true);
      const held = [];
      let mousePressed = false;
      let failure;
      try {
        for (const modifier of params.modifiers) {
          await sim.keyDown(modifier);
          held.push(modifier);
        }
        await sim.mouseDown("left");
        mousePressed = true;
        await moveAlongConfiguredPath(sim, from.nativeTarget, to.nativeTarget);
      } catch (error) {
        failure = error;
      }
      if (mousePressed) {
        try {
          await sim.mouseUp("left");
        } catch (error) {
          failure ??= error;
        }
      }
      for (const modifier of held.toReversed()) {
        try {
          await sim.keyUp(modifier);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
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
        await invokeAction(() => target.nativeTarget.performAction(action), "ACTION_UNAVAILABLE");
      }
    } else if (params.amount > 0) {
      await ensureForeground(target.resolved, target.frame);
      const [dx, dy] = scrollDelta(target, params.direction, params.amount);
      const sim = await inputSim();
      await invokeAction(async () => {
        await prepareCoordinatePointer(sim, target);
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
      await invokeAction(() => target.nativeTarget.typeText(params.text), "ACTION_UNAVAILABLE");
    } else {
      let resolved = target?.resolved;
      if (!resolved && params.appRef) resolved = await resolveAppAndWindow(params.appRef);
      if (!resolved) throw producerError("INVALID_APP", "event typing requires app_ref or target");
      await ensureForeground(resolved, target?.frame);
      const sim = await inputSim();
      if (target) {
        if (target.kind === "element")
          await invokeAction(() => target.nativeTarget.focus(), "ACTION_UNAVAILABLE");
        else {
          await invokeAction(async () => {
            await prepareCoordinatePointer(sim, target);
            await sim.click(target.nativeTarget);
            rememberCoordinateTarget(target);
          });
        }
      }
      await invokeAction(() => sim.typeText(params.text));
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
    if (action === "set_value") {
      await invokeAction(() => target.nativeTarget.setValue(params.value), "NOT_SETTABLE");
    } else if (action === "select_text") {
      const value = target.entry.row.value;
      if (params.textRange === undefined && value === null) {
        throw producerError("NOT_SELECTABLE", "element has no text value");
      }
      const [start, length] = params.textRange ?? [0, value.length];
      await invokeAction(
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
    await ensureForeground(resolved);
    const sim = await inputSim();
    for (let count = 0; count < params.repeat; count += 1) {
      if (params.holdSeconds > 0) {
        const pressed = [];
        let failure;
        try {
          for (const held of params.chord.held) {
            await invokeAction(() => sim.keyDown(held));
            pressed.push(held);
          }
          await invokeAction(() => sim.keyDown(params.chord.key));
          pressed.push(params.chord.key);
          await delay(params.holdSeconds * 1000);
        } catch (error) {
          failure = error;
        }
        // keyDown 或首个 keyUp 失败也必须继续释放已按下键，避免把系统留在 Ctrl/Meta 按住状态。
        for (const pressedKey of pressed.toReversed()) {
          try {
            await invokeAction(() => sim.keyUp(pressedKey));
          } catch (error) {
            failure ??= error;
          }
        }
        if (failure) throw failure;
      } else if (params.chord.held.length > 0) {
        await invokeAction(() => sim.chord(params.chord.key, params.chord.held));
      } else {
        await invokeAction(() => sim.press(params.chord.key));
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
    if (params.appRef) resolved = await resolveAppAndWindow(params.appRef);
    else {
      targetResolution = await snapshotFor(undefined, context);
      resolved = targetResolution.resolved;
    }
    await ensureForeground(resolved);
    await invokeAction(
      () => pasteAdapter({ text: params.text, format: params.format, context: context.raw }),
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
    await invokeAction(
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
