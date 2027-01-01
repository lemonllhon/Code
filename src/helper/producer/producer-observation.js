import { browserTabSignature, isBrowserTabButton, supportedBrowser } from "./browser-tab-guard.js";
import { checkActive } from "./producer-control.js";
import { describePointer } from "./producer-pointer.js";
import {
  checkFocus,
  checkOverlays,
  checkWindowForInput,
  createInputGuard,
  overlayBaseline,
} from "./input-guard.js";
import { TREE_UNAVAILABLE_REASON, mapXa11yError, producerError } from "./producer-errors.js";
import {
  canonicalAppRef,
  captureElementTree,
  containsDesktopPoint,
  diffElements,
  readBounds,
  readProperty,
  renderStateText,
  sameBackgroundControl,
  sameObservedElement,
  sameWindowGeometry,
  sessionMaps,
} from "./producer-tree.js";

export function createProducerObserver({
  platform,
  xa11y,
  discovery,
  readPointer,
  snapshots,
  baselines,
  maxElements,
  makeId,
}) {
  const { resolveAppAndWindow } = discovery;
  const observations = new WeakMap();
  let nextObservation = 0;

  async function captureScreenshot(module, windowHandle) {
    if (typeof module.screenshot !== "function") {
      throw producerError("HELPER_UNAVAILABLE", "xa11y screenshot API is unavailable");
    }
    const shot = await module.screenshot({ element: windowHandle });
    const width = readProperty(shot, "width");
    const height = readProperty(shot, "height");
    if (
      !Number.isSafeInteger(width) ||
      width <= 0 ||
      !Number.isSafeInteger(height) ||
      height <= 0
    ) {
      throw new Error("xa11y screenshot dimensions are invalid");
    }
    const png = shot.toPng();
    if (!Buffer.isBuffer(png)) throw new Error("xa11y screenshot PNG is invalid");
    return { shot, width, height, png };
  }

  async function getAppState(params, context) {
    // 指针不是普通观察。绕开模板加载、快照和展示基线，避免改变已有控件的输入授权。
    if (params.pointerOnly) {
      return describePointer(params.appRef, context, {
        resolveAppAndWindow,
        isVerifiedForeground,
        maxElements,
        readPointer,
      });
    }
    // 观察可能在异步的窗口枚举、采树或截图中被更新的请求取代。按进入顺序判定
    // 所有权，关闭会话时原快照表随之脱离，迟到的数据不能创建新会话或删除新目标。
    const sequence = ++nextObservation;
    const sessionSnapshots = sessionMaps(snapshots, context.key);
    const versions = sessionMaps(observations, sessionSnapshots);
    const resolved = await resolveAppAndWindow(params.appRef, true, context);
    const { targetKey } = resolved;
    if ((versions.get(targetKey) ?? 0) < sequence) versions.set(targetKey, sequence);
    const isCurrent = () =>
      snapshots.get(context.key) === sessionSnapshots && versions.get(targetKey) === sequence;
    function checkCurrent() {
      if (!isCurrent()) {
        throw producerError("STALE_STATE", "Window observation was superseded", {
          retry: "reobserve",
        });
      }
      try {
        checkActive(context);
      } catch (error) {
        invalidate();
        throw error;
      }
    }
    function invalidate() {
      if (!isCurrent()) return;
      sessionSnapshots.delete(targetKey);
      baselines.get(context.key)?.delete(targetKey);
    }
    checkCurrent();
    let tree;
    try {
      tree = await captureElementTree(resolved.window.handle, maxElements, context);
    } catch (error) {
      // 原先超限直接越过截图分支，回退使用旧帧或旧控件编号仍能派发输入。
      invalidate();
      throw error;
    }
    checkCurrent();
    const entries = tree.entries;
    const treeUnavailable = tree.treeUnavailable;
    const previousSnapshot = sessionSnapshots.get(resolved.targetKey);
    let frame = params.includeScreenshot ? undefined : previousSnapshot?.frame;
    let screenshot;
    let nonActionableReason;
    if (params.includeScreenshot) {
      try {
        const windowBounds = readBounds(resolved.window.handle);
        const module = await xa11y();
        checkActive(context);
        const captured = await captureScreenshot(module, resolved.window.handle);
        frame = {
          // 只保留原生映射，不把已交付给调用方的 PNG 另存一份到窗口缓存。
          shot: captured.shot,
          width: captured.width,
          height: captured.height,
          frameId: makeId(),
          guard: overlayBaseline(tree),
          // 原生像素映射固定在截屏时。之后的无图绑定只能沿用这份几何，不能改写旧帧。
          windowBounds,
          mappingAvailable:
            readProperty(captured.shot, "mappingAvailable", false) === true &&
            sameWindowGeometry(windowBounds, readBounds(resolved.window.handle)),
        };
        screenshot = {
          data: captured.png.toString("base64"),
          mime_type: "image/png",
          width: captured.width,
          height: captured.height,
          frame_id: frame.frameId,
        };
        if (!frame.mappingAvailable)
          nonActionableReason = "screenshot_coordinate_mapping_unavailable";
      } catch (error) {
        frame = undefined;
        if (treeUnavailable) {
          // 树和截图同时失败时，将原生截图错误交还调用方，同时撤销旧图和旧编号。
          invalidate();
          throw mapXa11yError(error, "STRUCTURED_STATE_UNAVAILABLE");
        }
        nonActionableReason = `screenshot_unavailable:${error instanceof Error ? error.name : "Error"}`;
      }
    }

    checkCurrent();
    // 只有当前观察同时拿到可映射 PNG，树降级才允许继续；否则维持结构化失败，避免把
    // 没有可操作坐标的半棵树误交给模型。include_screenshot=false 也不能借用旧帧绕过此门。
    if (treeUnavailable && (!params.includeScreenshot || !frame?.mappingAvailable)) {
      // 自绘窗的子树失效后，之前展示的索引也失效。只有 Helper 已确定的 PID 与窗口号
      // 才能让 SDK 保留绑定，等调用方显式取图；此处不签发新帧。
      if (params.includeScreenshot || params.treeShownToModel) invalidate();
      else baselines.get(context.key)?.delete(targetKey);
      const appRef = canonicalAppRef(resolved.app.record, resolved.window.record);
      throw producerError(
        "STRUCTURED_STATE_UNAVAILABLE",
        "accessibility tree is unavailable and no actionable screenshot is available",
        !params.includeScreenshot && appRef.pid !== undefined && appRef.window_id !== undefined
          ? { details: { reason: TREE_UNAVAILABLE_REASON, app_ref: appRef } }
          : undefined,
      );
    }

    const stateId = makeId();
    const app = { ...resolved.app.record };
    const window = { ...resolved.window.record };
    const sessionBaselines = sessionMaps(baselines, context.key);
    const baseline = resolved.windowIdentityStable
      ? sessionBaselines.get(resolved.targetKey)
      : undefined;
    if (treeUnavailable) sessionBaselines.delete(resolved.targetKey);
    const full = params.disableDiffing || !baseline || treeUnavailable;
    const changes = full ? undefined : diffElements(baseline.entries, entries);
    const snapshot = {
      stateId,
      targetKey: resolved.targetKey,
      app,
      window,
      appRef: canonicalAppRef(app, window),
      windowIdentityStable: resolved.windowIdentityStable,
      entries,
      complete: tree.complete,
      frame,
      treeUnavailable,
    };
    sessionSnapshots.set(resolved.targetKey, snapshot);
    if (params.treeShownToModel && resolved.windowIdentityStable && !treeUnavailable) {
      // 基线只保留控件和窗口身份。静默取图更新后旧截图的原生像素可以及时释放。
      sessionBaselines.set(resolved.targetKey, {
        stateId,
        entries,
        complete: tree.complete,
        app,
        window,
      });
    }

    return {
      state_id: stateId,
      tree_complete: tree.complete,
      ...(platform === "win32" && tree.complete && supportedBrowser(app)
        ? { native_tab_background_press: true }
        : {}),
      mode: full ? "full" : "incremental",
      base_state_id: full ? null : baseline.stateId,
      app,
      window,
      focused_element: entries.find((entry) => entry.row.focused)?.row.index ?? null,
      elements: entries.map((entry) => ({ ...entry.row })),
      text: renderStateText(app, window, stateId, entries, changes, treeUnavailable),
      ...(changes ? { changes } : {}),
      ...(screenshot ? { screenshot } : {}),
      ...(frame ? { frame_id: frame.frameId } : {}),
      ...(treeUnavailable ? { tree_unavailable_reason: TREE_UNAVAILABLE_REASON } : {}),
      ...(nonActionableReason ? { non_actionable_reason: nonActionableReason } : {}),
    };
  }

  async function snapshotFor(appRef, context) {
    const sessionSnapshots = snapshots.get(context.key);
    if (!sessionSnapshots || sessionSnapshots.size === 0) {
      throw producerError("ELEMENT_UNAVAILABLE", "session has no accessibility snapshot", {
        retry: "reobserve",
      });
    }
    if (appRef) {
      const resolved = await resolveAppAndWindow(appRef);
      const snapshot = sessionSnapshots.get(resolved.targetKey);
      if (!snapshot) {
        throw producerError("STALE_STATE", "latest app/window snapshot is unavailable", {
          retry: "reobserve",
        });
      }
      if (!snapshot.windowIdentityStable || !resolved.windowIdentityStable) {
        throw producerError("STALE_STATE", "window identity cannot be revalidated", {
          retry: "reobserve",
        });
      }
      return { snapshot, resolved };
    }
    if (sessionSnapshots.size !== 1) {
      throw producerError("ELEMENT_UNAVAILABLE", "target snapshot is ambiguous", {
        retry: "reobserve",
      });
    }
    const snapshot = sessionSnapshots.values().next().value;
    const resolved = await resolveAppAndWindow(snapshot.appRef);
    if (
      resolved.targetKey !== snapshot.targetKey ||
      !snapshot.windowIdentityStable ||
      !resolved.windowIdentityStable
    ) {
      throw producerError("STALE_STATE", "target window changed after observation", {
        retry: "reobserve",
      });
    }
    return { snapshot, resolved };
  }

  async function resolveTarget(
    target,
    appRef,
    context,
    { checkTab = false, semantic = false } = {},
  ) {
    const { snapshot, resolved } = await snapshotFor(appRef, context);
    if (target.type === "element") {
      if (snapshot.treeUnavailable) {
        throw producerError("ELEMENT_UNAVAILABLE", "accessibility tree is incomplete", {
          retry: "reobserve",
        });
      }
      const entry = snapshot.entries[target.index];
      const shown = baselines.get(context.key)?.get(snapshot.targetKey);
      const previous = shown?.entries[target.index];
      // 静默预读可能重建 Chromium 全部 UIA 句柄。关闭非当前标签需要对齐展示树与最新树，
      // 并将同一份证据带到派发前的最后一次检查。其余控件沿用原来的原生身份校验。
      const tabClose =
        platform === "win32" &&
        (supportedBrowser(shown?.app) || supportedBrowser(snapshot.app)) &&
        (isBrowserTabButton(shown?.entries, target.index) ||
          isBrowserTabButton(snapshot.entries, target.index));
      // Chrome 重新创建 UIA 关闭按钮时，无稳定 ID 的普通控件比对会拒绝后台语义按压。
      // 仅显式绑定且已展示的单击使用标签签名，其他调用不能靠复用同一原生句柄跳过校验。
      const backgroundTab = tabClose && semantic && !context.requireForeground;
      const tabSignature =
        tabClose &&
        checkTab &&
        shown &&
        appRef?.pid === snapshot.app.pid &&
        Number.isSafeInteger(appRef.window_id) &&
        appRef.window_id === snapshot.window.window_id
          ? browserTabSignature(shown, target.index, shown.app, shown.window, backgroundTab)
          : undefined;
      // 无稳定标识时只在明确后台语义操作中做严格整树比对。原事件和自动输入策略不变。
      const compareTree =
        semantic &&
        !context.requireForeground &&
        !tabClose &&
        !entry?.row.stable_id &&
        appRef?.pid === snapshot.app.pid &&
        Number.isSafeInteger(appRef?.window_id) &&
        appRef.window_id === snapshot.window.window_id &&
        snapshot.window.focused === false;
      if (
        !entry ||
        !previous ||
        previous.row.name !== entry.row.name ||
        previous.row.role !== entry.row.role ||
        previous.row.sensitive !== entry.row.sensitive ||
        previous.row.stable_id !== entry.row.stable_id ||
        (tabClose
          ? !tabSignature ||
            tabSignature !==
              browserTabSignature(
                snapshot,
                target.index,
                snapshot.app,
                snapshot.window,
                backgroundTab,
              )
          : compareTree
            ? !sameBackgroundControl(shown, snapshot, target.index)
            : !sameObservedElement(previous, entry, shown.entries, snapshot.entries))
      ) {
        throw producerError("ELEMENT_UNAVAILABLE", "element index is unknown or stale", {
          retry: "reobserve",
        });
      }
      return {
        kind: "element",
        nativeTarget: entry.handle,
        entry,
        snapshot,
        resolved,
        tabSignature,
        backgroundTab,
        compareTree,
      };
    }
    const frame = snapshot.frame;
    if (!frame || !frame.mappingAvailable || typeof frame.shot?.imageToDesktop !== "function") {
      throw producerError("STALE_STATE", "coordinate target has no actionable raster", {
        retry: "reobserve",
      });
    }
    if (target.frameId !== undefined && target.frameId !== frame.frameId) {
      throw producerError("STALE_STATE", "coordinate frame_id is stale", { retry: "reobserve" });
    }
    if (target.x >= frame.width || target.y >= frame.height) {
      throw producerError("INVALID_REQUEST", "coordinate is outside the referenced raster");
    }
    // 混合缩放的截图不能按单一 scale 反算。副屏负坐标合法，显示器空洞和
    // 窗外点不能交给系统输入，也不能把原生换算异常直接带给上层。
    let desktop;
    try {
      desktop = frame.shot.imageToDesktop(target.x, target.y);
    } catch {
      desktop = undefined;
    }
    if (!containsDesktopPoint(frame.windowBounds, desktop)) {
      throw producerError("STALE_STATE", "xa11y coordinate mapping failed", {
        retry: "reobserve",
      });
    }
    return { kind: "coordinate", nativeTarget: desktop, frame, snapshot, resolved };
  }

  async function isVerifiedForeground(resolved) {
    if (!resolved.window.record.focused) return false;
    if (!resolved.app.attachedByPid) return resolved.app.record.active;
    // App.byPid 无枚举生成的前台标记；事件输入仍要求窗口焦点与系统前台 PID 一致。
    const { App } = await xa11y();
    if (typeof App.foreground !== "function") return false;
    try {
      const foreground = await App.foreground({ timeout: 0 });
      return readProperty(foreground, "pid") === resolved.app.record.pid;
    } catch (error) {
      if (error?.name === "SelectorNotMatchedError") return false;
      throw mapXa11yError(error, "FOREGROUND_REQUIRED");
    }
  }

  function verifyCoordinateGeometry(resolved, coordinateFrame) {
    if (
      coordinateFrame &&
      !sameWindowGeometry(coordinateFrame.windowBounds, readBounds(resolved.window.handle))
    ) {
      throw producerError(
        "STALE_STATE",
        "Window geometry changed since the screenshot; observe again before coordinate input",
        {
          retry: "reobserve",
        },
      );
    }
  }

  async function verifyStillForeground(context, resolved, coordinateFrame) {
    checkActive(context);
    const ref = canonicalAppRef(resolved.app.record, resolved.window.record);
    const current = await resolveAppAndWindow(ref);
    checkActive(context);
    checkWindowForInput(current);
    if (
      !resolved.windowIdentityStable ||
      current.targetKey !== resolved.targetKey ||
      !(await isVerifiedForeground(current))
    ) {
      throw producerError("FOREGROUND_REQUIRED", "Foreground changed during input", {
        actionSent: context.sent,
      });
    }
    verifyCoordinateGeometry(current, coordinateFrame);
    checkActive(context);
    return current;
  }

  function keyboardFocus(entries) {
    const focused = entries.filter(({ row }) => row.depth > 0 && row.focused);
    // Windows 真机 UIA 同时标记 WebView 的祖先容器与文本框 focused。
    // 先序遍历中同一条祖先链的末项才是键盘目标，平级冲突才应拒绝。
    const focus = focused.at(-1);
    if (focused.some((entry) => entry !== focus && !focus.path.startsWith(entry.path + "."))) {
      throw producerError("FOREGROUND_REQUIRED", "Keyboard focus is ambiguous");
    }
    return focus;
  }

  async function bindPasteFocus(context, resolved, target) {
    // 旧逻辑在异步准备后只校验窗口。先保存当前焦点，让模拟器初始化、剪贴板
    // 借用与回读都只能作用于这一控件，且不向模型签发新树、截图或编号。
    const explicit = target?.kind === "element";
    async function capture() {
      const current = await verifyStillForeground(context, resolved);
      const tree = await captureElementTree(current.window.handle, maxElements, context);
      const field = keyboardFocus(tree.entries);
      await verifyStillForeground(context, resolved);
      if (explicit && (tree.treeUnavailable || !field)) {
        throw producerError("FOREGROUND_REQUIRED", "Paste requires a verifiable focused target");
      }
      checkOverlays(baselines.get(context.key)?.get(current.targetKey), tree);
      return { field, entries: tree.entries };
    }
    const before = explicit
      ? { field: target.entry, entries: target.snapshot.entries }
      : await capture();
    const shown = baselines.get(context.key)?.get(resolved.targetKey);
    if (!explicit && shown)
      checkFocus({ field: keyboardFocus(shown.entries), entries: shown.entries }, before);
    const expected = before.field;
    const readFocus = async () => {
      const { field, entries } = await capture();
      // 无显式编号的自绘窗口兼容原有前台校验。UIA 无稳定标识时，只在旧接口
      // 允许同路径、角色和几何的更新句柄。显式编号始终须满足原生身份约束。
      if (!expected && !field) return undefined;
      const sameSlot =
        !explicit &&
        expected &&
        field &&
        !expected.row.stable_id &&
        !field.row.stable_id &&
        expected.path === field.path &&
        sameWindowGeometry(expected.row.bounds, field.row.bounds);
      if (
        !expected ||
        !field ||
        field.row.role !== expected.row.role ||
        field.row.stable_id !== expected.row.stable_id ||
        !(sameSlot || sameObservedElement(expected, field, before.entries, entries))
      ) {
        throw producerError("FOREGROUND_REQUIRED", "Paste target lost keyboard focus");
      }
      return field.row.value ?? undefined;
    };
    const checkActive = async () => {
      await readFocus();
    };
    if (explicit) await checkActive();
    return { readFocus, checkActive };
  }

  function expectedField(target) {
    if (!target || target.snapshot.treeUnavailable) return undefined;
    if (target.kind === "element") return target.entry;
    const fields = target.snapshot.entries.filter(
      ({ row }) => row.editable && containsDesktopPoint(row.bounds, target.nativeTarget),
    );
    return fields.length === 1 ? fields[0] : undefined;
  }

  async function verifyTypingTarget(context, resolved, target) {
    const field = expectedField(target);
    if (!target) return verifyInput(context, resolved, { keyboard: true });
    // focus() 与 click() 可能触发同一窗口内的焦点转移。旧句柄是观察时的快照，
    // 只能使用重新枚举的窗口判定冲突。无稳定控件身份时不凭显示名称猜测。
    const current = await verifyStillForeground(context, resolved, target.frame);
    const tree = await captureElementTree(current.window.handle, maxElements, context);
    checkActive(context);
    checkOverlays(target.frame?.guard ?? baselines.get(context.key)?.get(current.targetKey), tree);
    if (!field) return verifyStillForeground(context, resolved, target.frame);
    const focus = keyboardFocus(tree.entries);
    if (context.requireForeground && target.kind === "element") {
      // 语音输入要求明确的、当前仍然可编辑的同一焦点。无焦点不能作为“没有冲突”放行。
      if (!focus?.row.editable || focus.row.sensitive || !focus.row.visible || !focus.row.enabled)
        throw producerError("FOREGROUND_REQUIRED", "An active editable field is required");
      checkFocus(
        { field, entries: target.snapshot.entries },
        { field: focus, entries: tree.entries },
      );
    }
    // Electron 的可编辑 UIA 控件可能没有 stableId。原位置仍有未聚焦的
    // 编辑框，而实际获得焦点的是另一位置时，不能把两者视为同一个控件。
    const differentField =
      field.row.editable &&
      focus?.row.editable &&
      !sameWindowGeometry(field.row.bounds, focus.row.bounds) &&
      tree.entries.some(
        ({ row }) =>
          row.editable && !row.focused && sameWindowGeometry(field.row.bounds, row.bounds),
      );
    const conflict =
      focus &&
      !sameObservedElement(field, focus, target.snapshot.entries, tree.entries) &&
      (differentField ||
        (field.row.stable_id && focus.row.stable_id) ||
        tree.entries.some(({ handle }) => handle === field.handle));
    if (
      conflict ||
      (field.row.focused && !focus) ||
      (focus && field.row.stable_id && focus.row.stable_id !== field.row.stable_id)
    ) {
      throw producerError("FOREGROUND_REQUIRED", "Keyboard focus changed during input", {
        actionSent: context.sent,
      });
    }
    // 最后一次异步操作之后仅复核，不能在用户已经切走时再次抢回窗口。
    await verifyStillForeground(context, resolved, target?.frame);
  }

  async function ensureForeground(context, resolved, coordinateFrame) {
    checkActive(context);
    checkWindowForInput(resolved);
    const foreground = await isVerifiedForeground(resolved);
    verifyCoordinateGeometry(resolved, coordinateFrame);
    checkActive(context);
    if (foreground) return;
    if (context.requireForeground) {
      throw producerError("FOREGROUND_REQUIRED", "Target window must already be foreground");
    }
    const ref = canonicalAppRef(resolved.app.record, resolved.window.record);
    if (!resolved.windowIdentityStable || ref.window_id === undefined) {
      throw producerError(
        "FOREGROUND_REQUIRED",
        "Select the target window and observe its stable window_id before event input",
      );
    }
    // 会话证据：跨 cell 手工聚焦后仍会失焦。由同一 Helper 在输入前聚焦一次并复核，
    // 不循环抢焦点，也不把 focus 受理当作已成功；任何失败都发生在原始输入发送前。
    try {
      await resolved.window.handle.focus();
    } catch (error) {
      const mapped = mapXa11yError(error, "FOREGROUND_REQUIRED");
      if (mapped.code === "PERMISSION_DENIED") throw mapped;
      throw producerError(
        "FOREGROUND_REQUIRED",
        `Window focus failed; select the bound target window and retry. ${mapped.message}`,
        { details: { app_ref: ref, focusAttempted: true } },
      );
    }
    const current = await resolveAppAndWindow(ref);
    if (
      current.targetKey !== resolved.targetKey ||
      !current.windowIdentityStable ||
      JSON.stringify(current.window.record.bounds) !== JSON.stringify(resolved.window.record.bounds)
    ) {
      throw producerError(
        "STALE_STATE",
        "Target window changed while focusing; observe again before input",
        { retry: "reobserve" },
      );
    }
    if (!(await isVerifiedForeground(current))) {
      throw producerError(
        "FOREGROUND_REQUIRED",
        "Target window is still not foreground after focus; select it manually before retrying input",
        { details: { app_ref: ref, focusAttempted: true } },
      );
    }
    verifyCoordinateGeometry(current, coordinateFrame);
  }

  const verifyInput = createInputGuard({
    snapshots,
    baselines,
    maxElements,
    resolveAppAndWindow,
    verifyStillForeground,
    keyboardFocus,
  });
  return {
    verifyInput,
    getAppState,
    snapshotFor,
    resolveTarget,
    ensureForeground,
    verifyStillForeground,
    verifyTypingTarget,
    bindPasteFocus,
  };
}
