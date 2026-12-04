import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { X } from "lucide-react";
import type { CuaPermissionPanelState, PrepareCuaHelperPermissionDragResult } from "@lcode/shared";
import { Button } from "@lcode/ui/controls";
import {
  CUA_APP_PICKER_MESSAGES,
  resolveCuaPermissionPanelMessages,
} from "./cuaPermissionPanelMessages.js";

export interface CuaPermissionPanelBridge {
  prepareDrag?(): Promise<PrepareCuaHelperPermissionDragResult>;
  copyHelperPath?(): Promise<boolean>;
  dismiss?(): void;
  startDrag?(): void;
  notifyDragEnded?(): void;
  onState?(callback: (state: CuaPermissionPanelState) => void): () => void;
}

export interface CuaPermissionPanelSnapshot {
  state?: CuaPermissionPanelState;
  helperDisplayName: string;
  prepareSettled: boolean;
}

export interface CuaPermissionPanelStore {
  getSnapshot(): CuaPermissionPanelSnapshot;
  subscribe(listener: () => void): () => void;
}

export function CuaPermissionPanelApp({
  bridge,
  store,
}: {
  bridge?: CuaPermissionPanelBridge;
  store: CuaPermissionPanelStore;
}) {
  const [snapshot, setSnapshot] = useState<CuaPermissionPanelSnapshot>(() => store.getSnapshot());
  const [copying, setCopying] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "retry">("idle");
  const dragStartedRef = useRef(false);
  const stateRef = useRef<CuaPermissionPanelState | undefined>(snapshot.state);

  useEffect(() => {
    setSnapshot(store.getSnapshot());
    return store.subscribe(() => {
      const next = store.getSnapshot();
      // Main 推送权限阶段变更后立刻同步提交 DOM，避免浮窗 showInactive 前闪烁或隐藏按钮延迟。
      flushSync(() => {
        if (next.state !== stateRef.current) {
          stateRef.current = next.state;
          setCopyStatus("idle");
        }
        setSnapshot(next);
      });
    });
  }, [store]);

  useEffect(() => {
    const notifyDragEnded = () => {
      if (!dragStartedRef.current) return;
      dragStartedRef.current = false;
      bridge?.notifyDragEnded?.();
    };
    document.addEventListener("mouseup", notifyDragEnded);
    return () => document.removeEventListener("mouseup", notifyDragEnded);
  }, [bridge]);

  const state = snapshot.state;
  const usesPicker = state?.mode === "app-picker";
  const messages = state ? resolveCuaPermissionPanelMessages(state.locale, state.permission) : null;
  const picker = state ? CUA_APP_PICKER_MESSAGES[state.locale] : null;
  const dismissLabel = messages?.dismiss ?? "收起引导";
  const copyLabel = !picker
    ? ""
    : copyStatus === "copied"
      ? picker.copied
      : copyStatus === "retry"
        ? picker.retry
        : picker.copy;

  useEffect(() => {
    if (!state || !messages) return;
    document.documentElement.lang = state.locale;
    document.title = messages.documentTitle;
  }, [messages, state]);

  const handleCopy = async () => {
    const current = stateRef.current;
    if (!current || current.mode !== "app-picker" || !snapshot.prepareSettled || copying) return;
    setCopying(true);
    const copied = await bridge?.copyHelperPath?.().catch(() => false);
    setCopying(false);
    if (stateRef.current !== current) return;
    setCopyStatus(copied ? "copied" : "retry");
  };

  return (
    <div className="relative flex h-full w-full items-center gap-4 rounded-2xl border border-border bg-background/95 px-5.5 text-ui-base text-foreground shadow-lg">
      <Button
        id="dismiss"
        type="button"
        variant="ghost"
        size="icon-xs"
        title={dismissLabel}
        aria-label={dismissLabel}
        className="absolute top-1.5 right-1.5 size-6 rounded-md text-foreground-subtle hover:text-foreground"
        onClick={() => bridge?.dismiss?.()}
      >
        <X className="size-3.5" aria-hidden="true" />
      </Button>

      <div
        id="tile"
        draggable={Boolean(state && !usesPicker)}
        title={usesPicker || !messages ? "" : messages.dragTitle}
        onDragStart={(event) => {
          // 必须阻止 HTML5 默认拖拽，改由 main 用 webContents.startDrag 发起原生文件拖拽——
          // 只有原生 drag session 才能被系统设置的权限列表接收。
          event.preventDefault();
          if (stateRef.current?.mode !== "drag") return;
          dragStartedRef.current = true;
          bridge?.startDrag?.();
        }}
        onDragEnd={() => {
          if (!dragStartedRef.current) return;
          dragStartedRef.current = false;
          bridge?.notifyDragEnded?.();
        }}
        className={`flex shrink-0 items-center gap-2.5 rounded-xl border border-border bg-surface px-3.5 py-2.5 ${
          state && !usesPicker ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div
          className="icon size-7 shrink-0 rounded-md bg-cover bg-center"
          style={
            state?.iconDataUrl
              ? { backgroundImage: `url("${state.iconDataUrl}")` }
              : { background: "linear-gradient(135deg, #1fa9fd, #f0bcee)" }
          }
        />
        <div id="appName" className="whitespace-nowrap text-ui-base font-semibold text-foreground">
          {snapshot.helperDisplayName}
        </div>
      </div>

      <svg
        className="cua-panel-arrow shrink-0 text-brand"
        width="26"
        height="26"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 20V5" />
        <path d="M5.5 11.5 12 5l6.5 6.5" />
      </svg>

      <div id="hint" className="min-w-0 leading-relaxed text-foreground-subtle">
        <span id="hintPrefix">{usesPicker ? picker?.hint : messages?.hintPrefix}</span>
        <strong id="permissionLabel" className="font-semibold text-foreground">
          {usesPicker ? "" : messages?.permissionLabel}
        </strong>
        <span id="hintSuffix">{usesPicker ? "" : messages?.hintSuffix}</span>
        <br />
        <span id="completion">{usesPicker ? picker?.completion : messages?.completion}</span>
        <Button
          id="copyHelperPath"
          type="button"
          variant="link"
          size="xs"
          hidden={!usesPicker}
          disabled={!snapshot.prepareSettled || copying}
          aria-live="polite"
          className={
            usesPicker ? "mt-0.5 block h-auto min-h-6 px-0 py-0.5 text-left text-brand" : "hidden"
          }
          onClick={() => {
            void handleCopy();
          }}
        >
          {copyLabel}
        </Button>
      </div>
    </div>
  );
}
