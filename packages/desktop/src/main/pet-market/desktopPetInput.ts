import type { DesktopPetInputRegions } from "@lcode/shared";

interface PetWindow {
  getBounds(): { x: number; y: number; width: number; height: number };
  webContents: { getZoomFactor(): number };
  setShape(regions: DesktopPetInputRegions["regions"]): void;
  setIgnoreMouseEvents(ignore: boolean, options?: { forward: boolean }): void;
}

/** Main 唯一持有当前窗口的输入几何；不接收会话、任务或宠物运行状态。 */
export function createDesktopPetInputController(
  platform: string,
  displayScale: (window: PetWindow) => number = () => 1,
) {
  const windows = new WeakMap<
    PetWindow,
    { input?: DesktopPetInputRegions; shape?: string; ignored: boolean }
  >();
  const ignoredOptions = platform === "darwin" ? { forward: true } : undefined;
  const refresh = (window: PetWindow) => {
    const entry = windows.get(window);
    if (!entry) return;
    const scale = window.webContents.getZoomFactor(),
      bounds = window.getBounds();
    const regions = (entry.input?.regions ?? []).flatMap((region) => {
      const x = Math.min(bounds.width, Math.floor(region.x * scale));
      const y = Math.min(bounds.height, Math.floor(region.y * scale));
      const width = Math.min(bounds.width, Math.ceil((region.x + region.width) * scale)) - x;
      const height = Math.min(bounds.height, Math.ceil((region.y + region.height) * scale)) - y;
      return width > 0 && height > 0 ? [{ x, y, width, height }] : [];
    });
    const ignored = regions.length === 0 || (platform === "darwin" && !entry.input?.pointerInside);
    // 视觉透明不会缩小系统命中矩形；按可见气泡和图像掩码裁剪，留白才能交给下方应用。
    // setShape([]) 会恢复整窗矩形，不能用它表示“没有命中区域”。
    if (!ignored && platform !== "darwin") {
      const shape = JSON.stringify([displayScale(window), regions]);
      if (entry.shape !== shape) {
        window.setShape(regions);
        entry.shape = shape;
      }
    }
    if (entry.ignored !== ignored) {
      window.setIgnoreMouseEvents(ignored, ignoredOptions);
      entry.ignored = ignored;
    }
  };
  return {
    begin(window: PetWindow) {
      windows.set(window, { ignored: true });
      window.setIgnoreMouseEvents(true, ignoredOptions);
    },
    update(window: PetWindow, input: DesktopPetInputRegions) {
      const entry = windows.get(window);
      if (!entry) return;
      entry.input = input;
      refresh(window);
    },
    pause(window: PetWindow) {
      const entry = windows.get(window);
      if (!entry) return;
      // 换绑只暂停旧命中；保留已绘制的窗口形状，避免重新露出整块画布。
      entry.input = undefined;
      refresh(window);
    },
    prepared(window: PetWindow) {
      return windows.get(window)?.input !== undefined;
    },
    refresh,
  };
}
