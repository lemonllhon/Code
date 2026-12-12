import type { WebFrameMain } from "electron";
import type { ControlledView } from "./browserCommandTypes.js";

export interface GuestWebContents {
  readonly id: number;
  readonly hostWebContents?: { getZoomFactor(): number } | null;
  readonly mainFrame: WebFrameMain;
  getType(): string;
  getZoomFactor(): number;
  setZoomFactor(factor: number): void;
  isDestroyed(): boolean;
  isCrashed?(): boolean;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  reload(): void;
  stop(): void;
  capturePage(): Promise<{ toPNG(): Buffer }>;
  executeJavaScript(script: string, userGesture?: boolean): Promise<unknown>;
  navigationHistory: {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
    getAllEntries(): Array<{ url: string; title?: string; pageState?: string }>;
    getActiveIndex(): number;
    restore(options: {
      entries: Array<{ url: string; title?: string; pageState?: string }>;
      index: number;
    }): Promise<void>;
  };
  close(options?: { waitForBeforeUnload?: boolean }): void;
  isCurrentlyAudible?(): boolean;
  isBeingCaptured?(): boolean;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
  debugger: {
    isAttached(): boolean;
    attach(protocolVersion?: string): void;
    detach(): void;
    sendCommand(method: string, params?: unknown, sessionId?: string): Promise<unknown>;
    on(event: "message", listener: (event: unknown, method: string, params: unknown) => void): void;
    removeListener(
      event: "message",
      listener: (event: unknown, method: string, params: unknown) => void,
    ): void;
  };
  once(event: "destroyed", listener: () => void): void;
  session?: {
    on(
      event: "will-download",
      listener: (event: unknown, item: GuestDownloadItem, contents: GuestWebContents) => void,
    ): void;
    removeListener(
      event: "will-download",
      listener: (event: unknown, item: GuestDownloadItem, contents: GuestWebContents) => void,
    ): void;
  };
}

export interface GuestDownloadItem {
  getSavePath(): string;
  once(event: "done", listener: (event: unknown, state: string) => void): void;
}

export function toControlledView(
  guest: GuestWebContents,
  normalizeScreenshotToCssPixels: boolean,
  captureViewportScreenshot: ControlledView["captureViewportScreenshot"] | undefined,
  assertCurrentGuest: () => void,
  sendCdpCommand: ControlledView["cdp"]["send"],
  resizeScreenshotToCssPixels: ControlledView["resizeScreenshotToCssPixels"],
): ControlledView {
  return {
    webContents: {
      loadURL: (url) => {
        assertCurrentGuest();
        return guest.loadURL(url);
      },
      getURL: () => {
        assertCurrentGuest();
        return guest.getURL();
      },
      getTitle: () => {
        assertCurrentGuest();
        return guest.getTitle();
      },
      canGoBack: () => {
        assertCurrentGuest();
        return guest.navigationHistory.canGoBack();
      },
      canGoForward: () => {
        assertCurrentGuest();
        return guest.navigationHistory.canGoForward();
      },
      goBack: () => {
        assertCurrentGuest();
        return guest.navigationHistory.goBack();
      },
      goForward: () => {
        assertCurrentGuest();
        return guest.navigationHistory.goForward();
      },
      reload: () => {
        assertCurrentGuest();
        return guest.reload();
      },
      executeJavaScript: (script) => {
        assertCurrentGuest();
        return guest.executeJavaScript(script, true);
      },
    },
    // sendGuestCdpCommand 是异步派发入口，包含绑定检查以及取消后的调试资源释放。
    cdp: { send: sendCdpCommand },
    captureViewportScreenshot,
    normalizeScreenshotToCssPixels,
    resizeScreenshotToCssPixels,
  };
}
