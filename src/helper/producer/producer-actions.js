import { setImmediate as yieldToBroker } from "node:timers/promises";
import {
  actionDelay,
  checkActive,
  invokeAction,
  withPressedInputs,
  supportsKeyPairs,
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

  async function holdModifiers(context, inputs, modifiers, verify) {
    for (const key of modifiers) {
      checkActive(context);
      await inputs.keyDown(key);
      context.sent = true;
      // 修饰键也可能打开菜单或改变焦点，派发下一个按键、点击或拖放前复核。
      await verify();
    }
  }

  function resolveActionTarget(params, context, checkTab = false) {
    return resolveTarget(params.target, params.appRef, context, {
      checkTab,
      semantic: params.strategy === "a11y",
    });
  }

  function verifySemantic(params, context, target, action) {
    return observer.verifyInput(context, target.resolved, {
      targets: [target],
      semantic: true,
      keyboard: action === "type" && target.entry.row.focused,
      semanticAction: params.strategy === "a11y" ? action : undefined,
    });
  }

  async function click(params, context) {
    const singleLeft =
      params.mouseButton === "left" && params.clickCount === 1 && params.modifiers.length === 0;
    const checkTab =
      singleLeft &&
      (params.strategy === "a11y" || (context.requireForeground && params.strategy === "event"));
    const target = await resolveActionTarget(params, context, checkTab);
    const canPress =
      target.kind === "element" && singleLeft && target.entry.row.actions.includes("press");
    if (params.strategy === "a11y" || (params.strategy === "auto" && canPress)) {
      if (!canPress)
        throw producerError("ACTION_UNAVAILABLE", "element has no compatible press action");
      await verifySemantic(params, context, target, "press");
      await invokeAction(context, () => target.nativeTarget.press(), "ACTION_UNAVAILABLE");
    } else {
      await ensureForeground(context, target.resolved, target.frame);
      const sim = await inputSim();
      await invokeAction(context, async () => {
        await prepareCoordinatePointer(context, sim, target);
        checkActive(context);
        const clickTarget = (held) =>
          sim.click(target.nativeTarget, {
            button: params.mouseButton,
            count: params.clickCount,
            held,
          });
        if (params.modifiers.length && supportsKeyPairs(sim)) {
          await withPressedInputs(sim, async (inputs) => {
            await holdModifiers(context, inputs, params.modifiers, () =>
              observer.verifyInput(context, target.resolved, { targets: [target] }),
            );
            checkActive(context);
            await clickTarget([]);
          });
        } else {
          await clickTarget(params.modifiers);
        }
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
      const verify = () => observer.verifyInput(context, to.resolved, { targets: [from, to] });
      const smooth =
        motion.profile === "smooth" && from.kind === "coordinate" && to.kind === "coordinate";
      if (
        !smooth &&
        (typeof sim.moveTo !== "function" ||
          typeof sim.mouseDown !== "function" ||
          typeof sim.mouseUp !== "function" ||
          (params.modifiers.length && !supportsKeyPairs(sim)))
      ) {
        await verify();
        checkActive(context);
        await sim.drag(from.nativeTarget, to.nativeTarget, { held: params.modifiers });
        rememberCoordinateTarget(to);
        return;
      }
      if (smooth) {
        await prepareCoordinatePointer(context, sim, from, true);
      } else {
        await verify();
        checkActive(context);
        await sim.moveTo(from.nativeTarget);
        context.sent = true;
        rememberCoordinateTarget(from);
      }
      // 移动到起点后必须同时复核终点。即使没有修饰键也不能省略。
      await verify();
      await withPressedInputs(sim, async (inputs) => {
        await holdModifiers(context, inputs, params.modifiers, verify);
        checkActive(context);
        await inputs.mouseDown("left");
        context.sent = true;
        checkActive(context);
        if (smooth) await moveAlongConfiguredPath(context, sim, from.nativeTarget, to.nativeTarget);
        else await sim.moveTo(to.nativeTarget);
      });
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
    const target = await resolveActionTarget(params, context);
    const action = `scroll_${params.direction}`;
    const canUseSemantic = target.kind === "element" && target.entry.row.actions.includes(action);
    if (params.strategy === "a11y" || (params.strategy === "auto" && canUseSemantic)) {
      if (!canUseSemantic) {
        throw producerError("ACTION_UNAVAILABLE", `element does not advertise ${action}`);
      }
      for (let count = 0; count < Math.ceil(params.amount); count += 1) {
        if (count) await yieldToBroker();
        await verifySemantic(params, context, target, action);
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
    if (params.target) target = await resolveActionTarget(params, context);
    const canUseSemantic =
      target?.kind === "element" && typeof target.nativeTarget.typeText === "function";
    if (params.strategy === "a11y" || (params.strategy === "auto" && canUseSemantic)) {
      if (!canUseSemantic)
        throw producerError(
          "ACTION_UNAVAILABLE",
          "type requires an element target for a11y strategy",
        );
      await verifySemantic(params, context, target, "type");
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
          // 语音组合动作已完成点击。此处再聚焦会把人手刚切走的焦点抢回来，改由下方现场复核。
          if (!context.requireForeground) {
            await invokeAction(context, () => target.nativeTarget.focus(), "ACTION_UNAVAILABLE");
          }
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
    const target = await resolveActionTarget(params, context);
    if (params.strategy === "event") {
      throw producerError("ACTION_UNAVAILABLE", `${action} has no event fallback`);
    }
    await verifySemantic(params, context, target, action);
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
      const { key, held } = params.chord;
      // 短组合与长按共用按键清理，避免原生整段快捷键中途失败时遗留 Alt 等修饰键。
      if (
        params.holdSeconds > 0 ||
        (supportsKeyPairs(sim) &&
          (held.length > 0 || ["Ctrl", "Shift", "Alt", "Meta"].includes(key)))
      ) {
        await invokeAction(context, () =>
          withPressedInputs(sim, async (inputs) => {
            await holdModifiers(context, inputs, held, () =>
              observer.verifyInput(context, resolved, { keyboard: true }),
            );
            checkActive(context);
            await inputs.keyDown(key);
            context.sent = true;
            if (params.holdSeconds > 0)
              await actionDelay(context, params.holdSeconds * 1000, delay);
          }),
        );
      } else if (held.length > 0) {
        await invokeAction(context, () => sim.chord(key, held));
      } else {
        await invokeAction(context, () => sim.press(key));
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
