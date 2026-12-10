import { useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import type {
  DesktopDialogAction,
  DesktopForceUpdateDialogState,
  DesktopForceUpdatePhase,
  Locale,
} from "@lcode/shared";
import { LCodeAboutLogo } from "@lcode/ui/brand-logo";
import { Button, Progress } from "@lcode/ui/controls";

const FORCE_UPDATE_PROMPT_HEIGHT = 256;
const FORCE_UPDATE_PROMPT_COMPACT_HEIGHT = 232;

function getForceUpdateMessages(locale: Locale) {
  if (locale === "zh-CN") {
    return {
      checkingTitle: "正在检查更新",
      checkingMessage: "请保持此窗口打开，LCode 正在查找可用更新。",
      downloadingTitle: "正在下载更新",
      downloadingVersionTitle: (version: string) => `正在下载更新 v${version}`,
      downloadingMessage: "下载完成后会自动安装，请勿关闭应用。",
      readyTitle: "更新已下载",
      readyMessage: "LCode 正在准备重启并安装更新。",
      installingTitle: "正在安装更新",
      installingMessage: "LCode 即将重启完成安装。",
      errorTitle: "自动升级失败",
      errorMessage: "你可以重试自动升级，或改用手动升级。",
      devSkippedTitle: "调试环境无法自动升级",
      devSkippedMessage: "自动升级仅在打包后的应用中可用，请使用手动升级或打包应用验证。",
      confirmCloseTitle: "自动升级正在进行",
      confirmCloseMessage:
        "关闭窗口会中断当前自动升级流程，旧版本仍然无法进入主界面。你可以继续等待，或确认关闭并退出。",
      confirmCloseButton: "确认关闭",
      continueUpdateButton: "继续更新",
      retryButton: "重试自动升级",
      checkingButton: "检查中...",
      downloadingButton: "下载中...",
      installingButton: "安装中...",
    };
  }
  return {
    checkingTitle: "Checking for updates",
    checkingMessage: "Keep this window open while LCode checks for updates.",
    downloadingTitle: "Downloading update",
    downloadingVersionTitle: (version: string) => `Downloading update v${version}`,
    downloadingMessage: "LCode will install the update automatically after download.",
    readyTitle: "Update downloaded",
    readyMessage: "LCode is preparing to restart and install the update.",
    installingTitle: "Installing update",
    installingMessage: "LCode will restart to finish installing the update.",
    errorTitle: "Auto update failed",
    errorMessage: "You can retry auto update or use manual update.",
    devSkippedTitle: "Auto update unavailable in development",
    devSkippedMessage:
      "Auto update is only available in packaged apps. Use manual update or test a packaged build.",
    confirmCloseTitle: "Auto update in progress",
    confirmCloseMessage:
      "Closing this window will stop the current auto update flow, and this old version still cannot open the main app. You can keep waiting or close and quit.",
    confirmCloseButton: "Close anyway",
    continueUpdateButton: "Continue update",
    retryButton: "Retry auto update",
    checkingButton: "Checking...",
    downloadingButton: "Downloading...",
    installingButton: "Installing...",
  };
}

function isActiveAutoPhase(kind: DesktopForceUpdatePhase["kind"]): boolean {
  return kind === "checking" || kind === "downloading" || kind === "ready" || kind === "installing";
}

export function DesktopForceUpdateView({
  state,
  onAction,
  onSetHeight,
}: {
  state: DesktopForceUpdateDialogState;
  onAction: (action: DesktopDialogAction) => void;
  onSetHeight: (height: number) => void;
}) {
  const [confirmingClose, setConfirmingClose] = useState(false);
  const messages = getForceUpdateMessages(state.locale);
  const phase = state.phase;

  // 当主进程切出活跃自动升级阶段（例如出错或回到 idle）时，自动退出二次确认态。
  useEffect(() => {
    if (!isActiveAutoPhase(phase.kind)) {
      setConfirmingClose(false);
    }
  }, [phase.kind]);

  const isCompact =
    !confirmingClose &&
    (phase.kind === "downloading" || phase.kind === "ready" || phase.kind === "installing");

  useEffect(() => {
    onSetHeight(isCompact ? FORCE_UPDATE_PROMPT_COMPACT_HEIGHT : FORCE_UPDATE_PROMPT_HEIGHT);
  }, [isCompact, onSetHeight]);

  let heading = state.title;
  let description = state.message;
  let showDetail = true;
  let progressPercent: number | undefined;
  let progressText = "";
  let quitLabel = state.quitButton;
  let autoLabel = state.autoButton;
  let autoDisabled = false;

  if (confirmingClose) {
    heading = messages.confirmCloseTitle;
    description = messages.confirmCloseMessage;
    quitLabel = messages.continueUpdateButton;
    autoLabel = messages.confirmCloseButton;
    autoDisabled = false;
  } else if (phase.kind === "checking") {
    heading = messages.checkingTitle;
    description = messages.checkingMessage;
    autoLabel = messages.checkingButton;
    autoDisabled = true;
  } else if (phase.kind === "downloading") {
    const parsed = Number.parseFloat(phase.progress ?? "");
    const hasProgress = Number.isFinite(parsed);
    heading = phase.version
      ? messages.downloadingVersionTitle(phase.version)
      : messages.downloadingTitle;
    description = messages.downloadingMessage;
    showDetail = false;
    progressPercent = hasProgress ? Math.max(0, Math.min(100, parsed)) : 0;
    progressText = hasProgress ? `${parsed.toFixed(0)}%` : "";
    autoLabel = hasProgress
      ? `${messages.downloadingButton} ${parsed.toFixed(0)}%`
      : messages.downloadingButton;
    autoDisabled = true;
  } else if (phase.kind === "ready" || phase.kind === "installing") {
    heading = phase.kind === "ready" ? messages.readyTitle : messages.installingTitle;
    description = phase.kind === "ready" ? messages.readyMessage : messages.installingMessage;
    showDetail = false;
    progressPercent = 100;
    progressText = "100%";
    autoLabel = messages.installingButton;
    autoDisabled = true;
  } else if (phase.kind === "error" || phase.kind === "dev-skipped") {
    heading = phase.kind === "dev-skipped" ? messages.devSkippedTitle : messages.errorTitle;
    description =
      phase.message ||
      (phase.kind === "dev-skipped" ? messages.devSkippedMessage : messages.errorMessage);
    autoLabel = messages.retryButton;
    autoDisabled = false;
  }

  const triggerAction = (rawAction: "auto" | "manual" | "quit") => {
    if (
      (rawAction === "quit" || rawAction === "manual") &&
      !confirmingClose &&
      isActiveAutoPhase(phase.kind)
    ) {
      setConfirmingClose(true);
      return;
    }
    if (confirmingClose) {
      if (rawAction === "quit") {
        setConfirmingClose(false);
        return;
      }
      if (rawAction === "auto") {
        onAction({ type: "force-update-action", action: "quit" });
        return;
      }
    }
    onAction({ type: "force-update-action", action: rawAction });
  };

  return (
    <main
      role="dialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
      className="flex h-full w-full select-none flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="relative flex h-9 shrink-0 items-center justify-between border-b border-border bg-surface pl-3.5 pr-1 [-webkit-app-region:drag]">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-5.5 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-brand-soft text-ui-xs font-semibold text-brand">
            {state.iconDataUrl ? (
              <img src={state.iconDataUrl} alt="" className="size-full object-cover" />
            ) : (
              <LCodeAboutLogo className="size-4" />
            )}
          </div>
          <span className="text-ui-base font-medium text-foreground">LCode</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={state.quitButton}
          className="h-8 w-10 rounded-none text-foreground-subtle hover:text-foreground [-webkit-app-region:no-drag]"
          onClick={() => triggerAction("quit")}
        >
          <X className="size-4" />
        </Button>
      </header>

      <section className="flex min-h-0 flex-1 flex-col gap-3.5 px-5 pt-4.5 pb-5">
        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-brand-soft text-brand"
          >
            <AlertTriangle className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1
              id="force-update-title"
              data-role="status-title"
              className="text-ui-lg font-semibold leading-snug text-foreground"
            >
              {heading}
            </h1>
            <p
              data-role="status-message"
              className="mt-1.5 text-ui-base leading-relaxed text-foreground-subtle"
            >
              {description}
            </p>
          </div>
        </div>

        {showDetail ? (
          <section
            data-role="detail"
            className="rounded-xl border border-border bg-surface px-3.5 py-3 text-ui-base leading-relaxed text-foreground"
          >
            {state.detailLines.map((line, index) => (
              <div key={index} className="whitespace-pre-wrap">
                {line}
              </div>
            ))}
          </section>
        ) : null}

        {progressPercent !== undefined ? (
          <section data-role="progress" aria-live="polite" className="flex flex-col gap-2">
            <Progress value={progressPercent} aria-valuenow={progressPercent} className="h-1.5" />
            {progressText ? (
              <div
                data-role="progress-text"
                className="text-ui-sm tabular-nums text-foreground-subtle"
              >
                {progressText}
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="mt-auto flex justify-end gap-2 [-webkit-app-region:no-drag]">
          <Button
            type="button"
            variant="outline"
            data-role="quit-button"
            onClick={() => triggerAction("quit")}
          >
            {quitLabel}
          </Button>
          <Button
            type="button"
            variant="secondary"
            data-role="manual-button"
            onClick={() => triggerAction("manual")}
          >
            {state.manualButton}
          </Button>
          <Button
            type="button"
            variant="default"
            data-role="auto-button"
            disabled={autoDisabled}
            onClick={() => triggerAction("auto")}
          >
            {autoLabel}
          </Button>
        </div>
      </section>
    </main>
  );
}
