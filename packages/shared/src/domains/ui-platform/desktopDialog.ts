import type { Locale } from "../../protocol/ipc/protocol.js";

export const DESKTOP_DIALOG_GET_STATE_CHANNEL = "lcode:desktop-dialog:get-state";
export const DESKTOP_DIALOG_STATE_CHANNEL = "lcode:desktop-dialog:state";
export const DESKTOP_DIALOG_ACTION_CHANNEL = "lcode:desktop-dialog:action";
export const DESKTOP_DIALOG_SET_HEIGHT_CHANNEL = "lcode:desktop-dialog:set-height";

export type DesktopForceUpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "downloading"; version?: string; progress?: string }
  | { kind: "ready"; version?: string }
  | { kind: "installing" }
  | { kind: "error"; message: string }
  | { kind: "dev-skipped"; message?: string };

export interface DesktopAboutDialogState {
  kind: "about";
  locale: Locale;
  applicationName: string;
  appVersion: string;
  versionLabel: string;
  copyright: string;
  optimizationLine: string;
  okButtonLabel: string;
}

export interface DesktopEndpointPromptState {
  kind: "endpoint-prompt";
  locale: Locale;
  title: string;
  label: string;
  placeholder: string;
  hint: string;
  cancelLabel: string;
  saveLabel: string;
  currentValue: string;
}

export interface DesktopForceUpdateDialogState {
  kind: "force-update";
  locale: Locale;
  title: string;
  message: string;
  detailLines: string[];
  autoButton: string;
  manualButton: string;
  quitButton: string;
  iconDataUrl: string | null;
  phase: DesktopForceUpdatePhase;
}

export type DesktopDialogState =
  | DesktopAboutDialogState
  | DesktopEndpointPromptState
  | DesktopForceUpdateDialogState;

export type DesktopDialogAction =
  | { type: "close" }
  | { type: "submit-endpoint"; value: string }
  | { type: "cancel-endpoint" }
  | { type: "force-update-action"; action: "auto" | "manual" | "quit" };

export interface DesktopDialogBridge {
  getInitialState(): Promise<DesktopDialogState | null>;
  onState(listener: (state: DesktopDialogState) => void): () => void;
  dispatch(action: DesktopDialogAction): void;
  setHeight(height: number): void;
}
