import type { BrowserWindowForTransparentBootstrap } from "./browserTransparentWindowBootstrap.js";

export interface BrowserWindowForActivity extends BrowserWindowForTransparentBootstrap {
  webContents: {
    id: number;
    isDestroyed(): boolean;
    capturePage(rect: { x: number; y: number; width: number; height: number }): Promise<unknown>;
  };
}

export interface GuestWebContentsForActivity {
  id: number;
  isDestroyed(): boolean;
  readonly hostWebContents: { id: number } | null;
  capturePage(rect: { x: number; y: number; width: number; height: number }): Promise<unknown>;
}

/** 任务与截图握手始终归原窗口，只有原生取帧与临时呈现跟随网页实际宿主。 */
export function resolveScreenshotHostWindow<T extends BrowserWindowForActivity>(
  owner: T | null,
  hostId: number | undefined,
  resolveToolWindow?: (ownerWebContentsId: number, hostWebContentsId: number) => T | null,
): T | null {
  if (!owner || owner.isDestroyed() || owner.webContents.isDestroyed() || hostId === undefined)
    return null;
  if (owner.webContents.id === hostId) return owner;
  const child = resolveToolWindow?.(owner.webContents.id, hostId);
  if (
    !child ||
    child.isDestroyed() ||
    child.webContents.isDestroyed() ||
    child.webContents.id !== hostId
  )
    return null;
  return child;
}
