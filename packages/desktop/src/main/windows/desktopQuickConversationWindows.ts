import {
  app,
  globalShortcut,
  ipcMain,
  screen,
  Menu,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
} from "electron";
import {
  PlatformChannels,
  quickConversationTargetSchema,
  quickConversationWindowControlSchema,
  DESKTOP_PET_WINDOW_SIZE,
  type QuickConversationWindowState,
  type QuickConversationWindowKind,
} from "@lcode/shared";
import {
  clampQuickConversationBounds,
  createQuickConversationShortcutOwner,
  createQuickConversationTargets,
} from "./quickConversationWindowPolicy.js";
import { createDesktopPetInputController } from "../pet-market/desktopPetInput.js";

interface Owner {
  window: BrowserWindow;
  children: Partial<Record<QuickConversationWindowKind, { id: string; window: BrowserWindow }>>;
  bounds: Partial<Record<QuickConversationWindowKind, Electron.Rectangle>>;
}
const owners = new Map<number, Owner>();
const nativeWindows = new WeakSet<BrowserWindow>();
const targets = createQuickConversationTargets();
let latestOwner: number | null = null;
let installed = false;
const petInput = createDesktopPetInputController(
  process.platform,
  (window) => screen.getDisplayMatching(window.getBounds()).scaleFactor,
);

export function isQuickConversationWindow(window: BrowserWindow) {
  return nativeWindows.has(window);
}

function showOwner(owner: Owner) {
  if (owner.window.isMinimized()) owner.window.restore();
  owner.window.show();
  owner.window.focus();
}

export function requestQuickConversation() {
  const target = targets.select();
  const owner = target ? owners.get(target.ownerId) : undefined;
  if (owner && !owner.window.isDestroyed() && target) {
    owner.window.webContents.send(PlatformChannels.QuickConversationRequested, { id: target.id });
  } else {
    const fallback = latestOwner === null ? undefined : owners.get(latestOwner);
    if (fallback && !fallback.window.isDestroyed()) showOwner(fallback);
  }
}

const shortcuts = createQuickConversationShortcutOwner(globalShortcut, requestQuickConversation);
export function configureQuickConversationShortcuts(
  overrides: Record<string, string[]> | undefined,
  recording: boolean,
) {
  shortcuts.configure(overrides, recording);
}
export function setQuickConversationShortcutRecording(active: boolean) {
  shortcuts.setRecording(active);
}

function state(owner: Owner, kind: QuickConversationWindowKind): QuickConversationWindowState {
  const child = owner.children[kind];
  return {
    alwaysOnTop: Boolean(child && !child.window.isDestroyed() && child.window.isAlwaysOnTop()),
    ...shortcuts.status(),
    petScale: kind === "pet" ? child?.window.webContents.getZoomFactor() : undefined,
  };
}

function destroyChild(owner: Owner, kind: QuickConversationWindowKind) {
  const child = owner.children[kind];
  delete owner.children[kind];
  if (child && !child.window.isDestroyed()) child.window.destroy();
}

function constrainWindow(window: BrowserWindow, kind: QuickConversationWindowKind) {
  const bounds = window.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const scale =
    kind === "pet"
      ? Math.min(
          window.webContents.getZoomFactor(),
          area.width / DESKTOP_PET_WINDOW_SIZE.width,
          area.height / DESKTOP_PET_WINDOW_SIZE.height,
        )
      : 1;
  if (kind === "pet") window.webContents.setZoomFactor(scale);
  window.setMinimumSize(
    Math.min(kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.width / 2 : 360, area.width),
    Math.min(kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.height / 2 : 320, area.height),
  );
  window.setBounds(clampQuickConversationBounds(bounds, area, kind, scale));
  if (kind === "pet") petInput.refresh(window);
}

export function configureQuickConversationOwner(window: BrowserWindow) {
  const ownerId = window.webContents.id;
  const owner: Owner = { window, children: {}, bounds: {} };
  owners.set(ownerId, owner);
  latestOwner = ownerId;
  window.on("focus", () => {
    latestOwner = ownerId;
    targets.focus(ownerId);
  });
  const reset = () => {
    targets.remove(ownerId);
    destroyChild(owner, "chat");
    destroyChild(owner, "pet");
  };
  window.webContents.on("did-start-navigation", (details) => {
    // loading 也覆盖 iframe；只在原主文档被替换时回收，避免嵌入预览加载误关悬浮窗。
    if (details.isMainFrame && !details.isSameDocument) reset();
  });
  window.webContents.on("render-process-gone", reset);
  window.once("closed", () => {
    reset();
    owners.delete(ownerId);
    if (latestOwner === ownerId) latestOwner = [...owners.keys()].at(-1) ?? null;
  });
  if (installed) return;
  installed = true;
  const constrainChildren = () => {
    for (const owner of owners.values()) {
      for (const kind of ["chat", "pet"] as const) {
        const child = owner.children[kind];
        if (child && !child.window.isDestroyed()) constrainWindow(child.window, kind);
      }
    }
  };
  screen.on("display-removed", constrainChildren);
  screen.on("display-metrics-changed", constrainChildren);
  ipcMain.handle(PlatformChannels.QuickConversationTarget, (event, raw: unknown) => {
    const input = quickConversationTargetSchema.parse(raw);
    const owner = owners.get(event.sender.id);
    if (!owner) throw Error("Quick conversation owner unavailable");
    const changed = targets.set(event.sender.id, input.id, input.available, input.petWindowId);
    if (changed && owner.children.pet) petInput.pause(owner.children.pet.window);
  });
  ipcMain.handle(PlatformChannels.QuickConversationWindowControl, (event, raw: unknown) => {
    const input = quickConversationWindowControlSchema.parse(raw);
    const source = owners.get(event.sender.id);
    const entry = source?.children[input.kind];
    if (!source || !entry || entry.id !== input.id || entry.window.isDestroyed())
      throw new Error("Quick conversation window owner unavailable");
    if (
      input.kind === "pet" &&
      "targetId" in input &&
      !targets.matchesPet(event.sender.id, input.id, input.targetId)
    )
      throw Error("Pet target expired");
    switch (input.action) {
      case "input-regions": {
        petInput.update(entry.window, {
          regions: input.regions,
          pointerInside: input.pointerInside,
        });
        break;
      }
      case "move": {
        const bounds = { ...entry.window.getBounds(), x: input.x, y: input.y };
        entry.window.setBounds(
          clampQuickConversationBounds(
            bounds,
            screen.getDisplayMatching(bounds).workArea,
            "pet",
            entry.window.webContents.getZoomFactor(),
          ),
        );
        break;
      }
      case "menu": {
        return new Promise<QuickConversationWindowState>((resolve, reject) => {
          let scale: number | undefined, menuAction: "manage" | "hide" | undefined;
          const chinese = input.locale === "zh-CN";
          const menu = Menu.buildFromTemplate([
            { label: chinese ? "缩放" : "Scale", enabled: false },
            ...[0.5, 0.75, 1, 1.5, 2].map((value) => ({
              label: `${value}×`,
              type: "radio" as const,
              checked: Math.abs(entry.window.webContents.getZoomFactor() - value) < 0.01,
              click: () => {
                scale = value;
              },
            })),
            { type: "separator" },
            {
              label: chinese ? "管理宠物" : "Manage pets",
              click: () => {
                menuAction = "manage";
              },
            },
            {
              label: chinese ? "关闭" : "Hide pet",
              click: () => {
                menuAction = "hide";
              },
            },
          ]);
          menu.popup({
            window: entry.window,
            callback: () => {
              // 菜单可在切换目标后才关闭；回调必须再次核对窗口代际，不能缩放新宠物。
              if (
                owners.get(event.sender.id) !== source ||
                source.children.pet !== entry ||
                entry.window.isDestroyed() ||
                !targets.matchesPet(event.sender.id, input.id, input.targetId)
              ) {
                reject(Error("Pet menu target expired"));
                return;
              }
              if (scale !== undefined) {
                entry.window.webContents.setZoomFactor(scale);
                constrainWindow(entry.window, "pet");
              }
              resolve({ ...state(source, "pet"), menuAction });
            },
          });
        });
      }
      case "show": {
        if (!matchesWindowTarget(event.sender.id, input.id, input.kind))
          throw new Error("Quick conversation target expired");
        if (input.kind === "pet" && entry.window.isVisible()) break;
        if (input.kind === "pet" && !petInput.prepared(entry.window))
          throw new Error("Pet input regions unavailable");
        constrainWindow(entry.window, input.kind);
        if (input.kind === "pet") entry.window.showInactive();
        else {
          entry.window.show();
          entry.window.focus();
        }
        break;
      }
      case "hide":
        if (input.kind === "pet") petInput.pause(entry.window);
        entry.window.hide();
        break;
      case "topmost":
        entry.window.setAlwaysOnTop(input.value);
        break;
      case "focus-owner":
        showOwner(source);
        break;
      case "dispose":
        destroyChild(source, input.kind);
        break;
    }
    return state(source, input.kind);
  });
  app.on("will-quit", () => shortcuts.dispose());
}

export function quickConversationWindowId(name: string): string | null {
  const match = /^lcode-(?:quick|pet)-([0-9a-f-]{36})$/u.exec(name);
  return match?.[1] ?? null;
}

function matchesWindowTarget(ownerId: number, id: string, kind: QuickConversationWindowKind) {
  return kind === "pet" ? targets.matchesPet(ownerId, id) : targets.matches(ownerId, id);
}

export function quickConversationWindowOptions(
  ownerId: number,
  id: string,
  kind: QuickConversationWindowKind = "chat",
): BrowserWindowConstructorOptions | null {
  const owner = owners.get(ownerId);
  if (!owner || !matchesWindowTarget(ownerId, id, kind)) return null;
  destroyChild(owner, kind);
  const origin = owner.window.getBounds();
  // 恢复时按该角色自身的位置匹配屏幕，避免跨屏拖动后换目标又跳回主窗口所在屏。
  const workArea = screen.getDisplayMatching(owner.bounds[kind] ?? origin).workArea;
  const pet = owner.children.pet?.window.getBounds();
  const initial =
    kind === "pet"
      ? {
          x: workArea.x + workArea.width - DESKTOP_PET_WINDOW_SIZE.width - 24,
          y: workArea.y + workArea.height - DESKTOP_PET_WINDOW_SIZE.height - 24,
          ...DESKTOP_PET_WINDOW_SIZE,
        }
      : pet
        ? { x: pet.x - 532, y: pet.y + pet.height - 680, width: 520, height: 680 }
        : { x: origin.x + 40, y: origin.y + 60, width: 520, height: 680 };
  const bounds = clampQuickConversationBounds(owner.bounds[kind] ?? initial, workArea, kind);
  return {
    ...bounds,
    minWidth: Math.min(kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.width / 2 : 360, workArea.width),
    minHeight: Math.min(kind === "pet" ? DESKTOP_PET_WINDOW_SIZE.height / 2 : 320, workArea.height),
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: kind === "chat",
    transparent: kind === "pet",
    thickFrame: kind === "chat",
    hasShadow: kind === "chat",
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    backgroundColor: kind === "pet" ? "#00000000" : "#202020",
    webPreferences: {
      preload: "",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      webSecurity: true,
      // 原因：桌宠/快聊子窗口与主窗口共享同一 Renderer 进程，永久 backgroundThrottling=false
      // 会绕过主窗口的后台节流保护并导致 Renderer + GPU 进程持续满载；首次命中区域已由
      // useDesktopPetInputRegions 经 queueMicrotask 同步，不依赖禁用后台节流。
      zoomFactor: kind === "pet" ? 1 : owner.window.webContents.getZoomFactor(),
    },
  };
}

export function attachQuickConversationWindow(
  ownerId: number,
  id: string,
  window: BrowserWindow,
  kind: QuickConversationWindowKind = "chat",
) {
  const owner = owners.get(ownerId);
  if (!owner || !matchesWindowTarget(ownerId, id, kind)) {
    window.destroy();
    return;
  }
  nativeWindows.add(window);
  owner.children[kind] = { id, window };
  if (kind === "pet") petInput.begin(window);
  const saveBounds = () => {
    if (!window.isDestroyed()) owner.bounds[kind] = window.getBounds();
  };
  window.on("move", () => {
    saveBounds();
    // 形状按设备 DPI 落到原生窗口；跨屏后即使 CSS 尺寸相同也必须重新应用。
    if (kind === "pet") petInput.refresh(window);
  });
  window.on("resize", () => {
    saveBounds();
    if (kind === "pet") petInput.refresh(window);
  });
  window.on("focus", () => {
    latestOwner = ownerId;
    targets.focus(ownerId);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("close", (event) => {
    // 系统 × 仅隐藏；原 Renderer 先放回唯一 Composer，不能销毁附件草稿和上传控制器。
    event.preventDefault();
    window.hide();
    void window.webContents
      .executeJavaScript('window.dispatchEvent(new Event("lcode-quick-window-close-requested"))')
      .catch(() => {});
  });
  window.once("closed", () => {
    if (owner.children[kind]?.window === window) delete owner.children[kind];
  });
}
