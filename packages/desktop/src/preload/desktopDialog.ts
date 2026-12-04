/**
 * 桌面轻量原生弹窗（关于、端点设置、强制升级）专用 preload。
 *
 * 仅暴露最小 IPC 契约，不接入主窗口的 MessagePort / RPC 服务，保持沙箱隔离与最小攻击面。
 */
import { contextBridge, ipcRenderer } from "electron";
import {
  DESKTOP_DIALOG_ACTION_CHANNEL,
  DESKTOP_DIALOG_GET_STATE_CHANNEL,
  DESKTOP_DIALOG_SET_HEIGHT_CHANNEL,
  DESKTOP_DIALOG_STATE_CHANNEL,
  type DesktopDialogAction,
  type DesktopDialogBridge,
  type DesktopDialogState,
} from "@lcode/shared";

const bridge: DesktopDialogBridge = {
  getInitialState: () =>
    ipcRenderer.invoke(DESKTOP_DIALOG_GET_STATE_CHANNEL) as Promise<DesktopDialogState | null>,
  onState: (listener) => {
    const handler = (_event: unknown, state: DesktopDialogState) => listener(state);
    ipcRenderer.on(DESKTOP_DIALOG_STATE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(DESKTOP_DIALOG_STATE_CHANNEL, handler);
  },
  dispatch: (action: DesktopDialogAction) => {
    ipcRenderer.send(DESKTOP_DIALOG_ACTION_CHANNEL, action);
  },
  setHeight: (height: number) => {
    ipcRenderer.send(DESKTOP_DIALOG_SET_HEIGHT_CHANNEL, height);
  },
};

contextBridge.exposeInMainWorld("desktopDialog", bridge);
