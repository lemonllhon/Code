import { actionDelay, checkActive } from "./producer-control.js";
import {
  HELPER_BUNDLE_ID,
  DEV_CUA_HELPER_BUNDLE_ID,
} from "../../contracts/broker-helper-constants.js";
import { normalizeInstalledAppLookupKey } from "../launcher/installed-app-launcher.js";
import {
  APP_DISCOVERY_HINT,
  MAX_WINDOWS_PID,
  Xa11yProducerError,
  mapXa11yError,
  producerError,
} from "./producer-errors.js";
import {
  appRecord,
  internalWindowIdentity,
  matchesAppRef,
  matchesLaunchedApp,
  popupRole,
  readProperty,
  windowRecord,
} from "./producer-tree.js";

export function createProducerDiscovery({
  xa11y,
  platform,
  launcher,
  launchPollAttempts,
  launchPollIntervalMs,
  delay,
}) {
  const launchAttempts = new Map();

  async function listAppHandles() {
    try {
      const apps = await (await xa11y()).App.list();
      if (!Array.isArray(apps)) throw new Error("xa11y App.list() returned invalid data");
      return apps.map((handle) => ({ handle, record: appRecord(handle) }));
    } catch (error) {
      throw mapXa11yError(error, "INTERNAL");
    }
  }

  function resolveUniqueApp(matches) {
    if (matches.length === 0) {
      throw producerError(
        "APP_NOT_FOUND",
        `The application reference did not resolve on the current control desktop. ${APP_DISCOVERY_HINT}`,
        { retry: "reobserve" },
      );
    }
    if (matches.length !== 1) {
      throw producerError("AMBIGUOUS_APP", "application reference matched more than one app", {
        retry: "never",
      });
    }
    return matches[0];
  }

  async function resolveWindowsAppByPid(ref) {
    const { App } = await xa11y();
    if (typeof App.byPid !== "function" || ref.pid > MAX_WINDOWS_PID) return undefined;
    try {
      const handle = await App.byPid(ref.pid, { timeout: 0 });
      const record = appRecord(handle);
      if (matchesAppRef(record, ref)) return { handle, record, attachedByPid: true };
    } catch (error) {
      if (error?.name !== "SelectorNotMatchedError") throw mapXa11yError(error, "INTERNAL");
    }
    return undefined;
  }

  function canLaunch(ref) {
    return (
      launcher &&
      ref.pid === undefined &&
      ref.window_id === undefined &&
      (ref.name !== undefined || ref.bundle_id !== undefined)
    );
  }

  function mapLauncherError(error) {
    if (error instanceof Xa11yProducerError) return error;
    const code = error?.code;
    if (
      code === "APP_NOT_FOUND" ||
      code === "AMBIGUOUS_APP" ||
      code === "LAUNCH_FAILED" ||
      code === "CONTROL_STOPPED"
    ) {
      const message = error.message || "installed application launch failed";
      return producerError(
        code,
        code === "APP_NOT_FOUND" ? `${message} ${APP_DISCOVERY_HINT}` : message,
        {
          details: error.details,
          retry: code === "CONTROL_STOPPED" ? "never" : "reobserve",
        },
      );
    }
    return producerError("LAUNCH_FAILED", "installed application launch failed", {
      retry: "reobserve",
    });
  }

  async function listWindowHandles(app) {
    try {
      const windows = await app.handle.windows();
      if (!Array.isArray(windows)) throw new Error("xa11y App.windows() returned invalid data");
      return windows.map((handle, index) => ({ handle, record: windowRecord(handle, index) }));
    } catch (error) {
      throw mapXa11yError(error, "INTERNAL");
    }
  }

  function selectWindow(windows, ref) {
    if (ref.window_id !== undefined) {
      const matches = windows.filter(({ record }) => record.window_id === ref.window_id);
      return matches.length === 1
        ? { window: matches[0], selection: `window:${ref.window_id}` }
        : undefined;
    }
    // Bug 根因：本地化 app_ref 可能与进程名不同，同一进程又有聊天窗/媒体窗；先用唯一
    // 精确标题绑定，不能让另一个恰好 focused/main 的兄弟窗抢走目标。
    const titled =
      ref.name === undefined ? [] : windows.filter(({ record }) => record.title === ref.name);
    if (titled.length === 1) return { window: titled[0], selection: "title" };
    const focused = windows.filter(({ record }) => record.focused);
    const main = windows.filter(({ record }) => record.main === true);
    if (focused.length === 1) return { window: focused[0], selection: "focused" };
    if (main.length === 1) return { window: main[0], selection: "main" };
    return windows.length === 1 ? { window: windows[0], selection: "sole" } : undefined;
  }

  async function launchAndWaitForApp(ref, context) {
    checkActive(context);
    let installed;
    try {
      installed = await launcher.launch(ref);
      context.sent = true;
    } catch (error) {
      throw mapLauncherError(error);
    }
    for (let attempt = 0; attempt < launchPollAttempts; attempt += 1) {
      checkActive(context);
      // Bug 根因：launcher 已唯一解析出安装身份后，旧代码仍用用户原始别名做严格相等，
      // 启动成功的 QQScLauncher/QQ 等名称差异会一直轮询到 APP_NOT_READY。
      const matches = (await listAppHandles()).filter(({ record }) =>
        matchesLaunchedApp(record, ref, installed, platform),
      );
      if (matches.length === 1) {
        const windows = await listWindowHandles(matches[0]);
        if (selectWindow(windows, ref)) return matches[0];
      }
      if (matches.length > 1) resolveUniqueApp(matches);
      if (attempt + 1 < launchPollAttempts) await actionDelay(context, launchPollIntervalMs, delay);
    }
    throw producerError("APP_NOT_READY", "launched application is not ready for observation", {
      retry: "retry",
    });
  }

  async function ensureLaunchedApp(ref, context) {
    const key = normalizeInstalledAppLookupKey(ref, platform);
    let attempt = launchAttempts.get(key);
    if (!attempt) {
      // Bug 根因：producer 过去把“未运行”和“未安装”都直接判为 APP_NOT_FOUND，SDK 的
      // getApp 因而永远不会启动桌面应用。启动 promise 由 producer 唯一持有，避免并发重复副作用。
      attempt = launchAndWaitForApp(ref, context).finally(() => {
        if (launchAttempts.get(key) === attempt) launchAttempts.delete(key);
      });
      launchAttempts.set(key, attempt);
    }
    return attempt;
  }

  async function findAppsByWindowTitle(apps, ref) {
    if (ref.name === undefined) return [];
    const matches = [];
    for (const app of apps) {
      try {
        const windows = await listWindowHandles(app);
        if (windows.some(({ record }) => record.title === ref.name)) matches.push(app);
      } catch {
        // 窗口枚举失败不应把一个可通过 launcher 解析的应用误报成内部错误；
        // 后续仍会走安装身份解析与有界启动路径。
      }
    }
    return matches;
  }

  async function resolveApp(ref, allowLaunch = false, context) {
    const apps = await listAppHandles();
    const matches = apps.filter(({ record }) => matchesAppRef(record, ref));
    if (matches.length > 0) return resolveUniqueApp(matches);
    // Windows 的应用清单可能漏掉 UIA 能按 PID 附着的窗口。只在同一 provider 查一次，
    // 显式 PID 匹配失败时不能再用名称或窗口标题改绑其它进程。
    if (ref.pid !== undefined) {
      if (platform === "win32" && !apps.some(({ record }) => record.pid === ref.pid)) {
        const attached = await resolveWindowsAppByPid(ref);
        if (attached) return attached;
      }
      return resolveUniqueApp(matches);
    }
    if (!allowLaunch) return resolveUniqueApp(matches);

    // Bug 根因：Windows live app 名仅含通用 launcher 后缀时，严格查询会把“已运行”
    // 误判成“未运行”并产生第二次启动副作用。先按平台规则做唯一 live 复核。
    const normalizedMatches = apps.filter(({ record }) =>
      matchesLaunchedApp(record, ref, undefined, platform),
    );
    if (normalizedMatches.length > 0) return resolveUniqueApp(normalizedMatches);
    const titleMatches = await findAppsByWindowTitle(apps, ref);
    if (titleMatches.length > 0) {
      // Bug 根因：微信等自绘应用的进程名（Weixin）与窗口标题（微信）可本地化不同，
      // 且 Start Apps 可能把同名 UWP 入口列在前面。窗口标题是当前 live app 的事实，
      // 唯一命中时应直接绑定，不能因为安装项名称不一致再次启动。
      return resolveUniqueApp(titleMatches);
    }
    if (!canLaunch(ref)) return resolveUniqueApp(normalizedMatches);
    if (typeof launcher.resolve === "function") {
      try {
        // 仅在窗口标题没有唯一命中时解析安装身份；若安装项本身也未映射到 live app，
        // 下面的 launchAndWaitForApp 会以同一身份有界启动，不凭猜测绑定其它进程。
        const installed = await launcher.resolve(ref);
        const running = apps.filter(({ record }) =>
          matchesLaunchedApp(record, ref, installed, platform),
        );
        if (running.length > 0) return resolveUniqueApp(running);
      } catch (error) {
        if (error?.code !== "APP_NOT_FOUND") throw mapLauncherError(error);
      }
    }
    checkActive(context);
    return await ensureLaunchedApp(ref, context);
  }

  async function resolveAppAndWindow(ref, allowLaunch = false, context) {
    const app = await resolveApp(ref, allowLaunch, context);
    // 助手抢到焦点时不能反过来读写自己。只匹配独立进程，不封锁 LCode 自检窗口。
    if (
      app.record.pid === process.pid ||
      [HELPER_BUNDLE_ID, DEV_CUA_HELPER_BUNDLE_ID, "dev.lcode.dive"].includes(
        app.record.bundle_id,
      ) ||
      /^lcode[ _-]?(?:dive|desktop[ _-]?assistant|computer[ _-]?use|cua[ _-]?helper)(?:\.exe|\.app)?$/iu.test(
        app.record.name?.trim(),
      )
    ) {
      throw producerError("PERMISSION_DENIED", "Control of the assistant itself is not allowed");
    }
    const windows = await listWindowHandles(app);
    const selected = selectWindow(windows, ref);
    if (!selected) {
      throw producerError("STALE_STATE", "target window is unavailable or ambiguous", {
        retry: "reobserve",
      });
    }
    const { window, selection } = selected;
    const stableIdentity = internalWindowIdentity(window.handle, window.record);
    const pid = app.record.pid;
    if (pid === null) {
      throw producerError("INVALID_APP", "target app has no process identity");
    }
    // 平台未给 stableId/window_id 时仍允许读取树并返回 window_id:null；内部 selection key
    // 只用于保存本次观察，绝不冒充可回传的窗口身份。此类 snapshot 的动作会在复核时拒绝。
    const identity = stableIdentity ?? `selection:${selection}`;
    // 后台浏览器可能有未聚焦的原生保存提示，标签操作需要单独识别这类兄弟弹窗。
    let siblingPopup = false,
      siblingForeground = false;
    for (const candidate of windows) {
      if (candidate === window || !candidate.record.onscreen) continue;
      const dialog =
        popupRole(readProperty(candidate.handle, "role")) || popupRole(candidate.record.subrole);
      const raw = readProperty(candidate.handle, "raw");
      siblingPopup ||= dialog || raw?.modal === true || raw?.ax_modal === true;
      // 保留其他动作对前台兄弟弹窗的现有判断。
      siblingForeground ||= dialog && candidate.record.focused;
    }
    return {
      app,
      window,
      siblingPopup,
      siblingForeground,
      targetKey: `${pid}\u0000${identity}`,
      windowIdentityStable: stableIdentity !== null,
    };
  }

  async function listApps() {
    return (await listAppHandles()).map(({ record }) => ({ ...record }));
  }

  async function listWindows(params) {
    const app = await resolveApp(params.appRef);
    let windows = await listWindowHandles(app);
    if (params.appRef.window_id !== undefined) {
      windows = windows.filter(({ record }) => record.window_id === params.appRef.window_id);
      if (windows.length !== 1) {
        throw producerError("STALE_STATE", "window_id did not resolve uniquely", {
          retry: "reobserve",
        });
      }
    }
    return windows.map(({ record }) => ({ ...record }));
  }

  return {
    resolveAppAndWindow,
    listApps,
    listWindows,
  };
}
