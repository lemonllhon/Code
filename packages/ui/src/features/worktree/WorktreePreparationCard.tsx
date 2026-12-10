import { useEffect, useState } from "react";
import { useWorktreePreparation } from "@/features/worktree/hooks/useWorktreePreparation.js";
import type { WorktreeBinding } from "@lcode/services";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  LoaderIcon,
} from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";

export function LiveWorktreePreparationCard({
  binding,
  onSettled,
}: {
  binding: WorktreeBinding;
  onSettled?: () => Promise<void>;
}) {
  const state = useWorktreePreparation(
    binding.originalWorkspacePath,
    binding.originalWorkspaceIdentity,
    binding.status === "preparing" ? binding.requestId : undefined,
  );
  useEffect(() => {
    if (binding.status === "preparing" && state.binding && state.binding.status !== "preparing")
      void onSettled?.();
  }, [binding.status, state.binding?.status, onSettled]);
  return <WorktreePreparationCard binding={state.binding ?? binding} error={state.error} />;
}

export function WorktreePreparationCard({
  binding,
  error,
  pending = false,
  managementMode = false,
  onCancel,
  onLocal,
  onRetry,
  actionPending = false,
}: {
  binding: WorktreeBinding | null;
  error?: string;
  pending?: boolean;
  managementMode?: boolean;
  actionPending?: boolean;
  onCancel?: () => void;
  onLocal?: () => void;
  onRetry?: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const [expanded, setExpanded] = useState(false);
  const text = (key: string) => intl.formatMessage({ id: `worktree.preparation.${key}` });
  const stage = binding?.preparation?.stage ?? "workspace";
  const ready = stage === "ready";
  const cancelled = binding?.status === "cancelled";
  const failed = binding?.status === "failed" || Boolean(error);
  // P2-07a 五阶段（spec §15.1）：托管环境投影存在时展开工具/依赖子阶段；
  // 非托管准备保持原三步，不伪造托管阶段。
  const runtimeStage = binding?.preparation?.runtimeStage;
  const steps = (
    runtimeStage
      ? ["workspace", "checkout", "tools", "dependencies"]
      : ["workspace", "checkout", "environment"]
  ) as readonly string[];
  const stepKeys = runtimeStage
    ? { tools: "tools", dependencies: "dependencies" }
    : { tools: "environment", dependencies: "environment" };
  const runtimeStep =
    runtimeStage === "resolvingTools" || runtimeStage === "installingTools"
      ? "tools"
      : runtimeStage === "preparingDependencies"
        ? "dependencies"
        : null;
  const activeRaw = binding?.preparation?.activeStep ?? stage;
  // 修复依据：非托管三步里 environment 是合法步骤，此前误映射到 checkout，
  // 会把已进入环境准备的事实显示成仍在检出（conversation-send E2E 与 spec §15.1 均要求 environment=running）。
  const current =
    activeRaw === "environment" && runtimeStage
      ? steps.indexOf(runtimeStep ?? "tools")
      : steps.indexOf(activeRaw);
  const cancelling = binding?.preparation?.cancelRequested && !cancelled;
  const log = binding?.preparation?.log ?? "";
  const toolSource = binding?.preparation?.toolSource;
  const hasNoEnvironmentNote =
    binding?.preparation?.environmentSource === "none" && (ready || stage === "environment");
  const statusLabel =
    binding?.creationReceipt && !ready && !cancelled
      ? intl.formatMessage({
          id:
            binding.status === "preparing"
              ? "worktree.recovery.preparing"
              : "worktree.recovery.createdNeedsDecision",
        })
      : text(cancelled ? "cancelled" : ready ? "ready" : failed ? "failed" : "title");
  // 就绪态将两行冗长说明缩写并内联至「已创建工作树」右侧，充分利用横向空间，完整说明保留在展开详情内。
  const readyInlineSummary = text(
    hasNoEnvironmentNote ? "readySummaryNoEnvironment" : "readySummary",
  );
  const readySummaryTitle = [
    text("readyDescription"),
    toolSource ? text(`toolSource.${toolSource}`) : null,
    hasNoEnvironmentNote ? text("noEnvironment") : null,
  ]
    .filter(Boolean)
    .join(" ");
  const showRetry = Boolean(failed && onRetry && !cancelling);
  const showLocal = Boolean(onLocal && !ready);
  const showCancel = Boolean(onCancel && (pending || binding?.recovery) && !ready && !cancelled);
  const hasActions = showRetry || showLocal || showCancel;
  return (
    <section
      className="basis-full min-w-0 w-full rounded-xl border border-border/75 bg-surface/55 px-3 py-2 text-ui-sm"
      data-testid="worktree-preparation-card"
      aria-label={text("title")}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground">
            <FolderGit2Icon className="size-4 shrink-0 text-foreground-subtle" />
            <span role="status">{statusLabel}</span>
          </span>
          {ready ? (
            <>
              <span aria-hidden="true" className="hidden text-foreground-subtlest sm:inline">
                ·
              </span>
              <span
                data-testid="worktree-preparation-ready-summary"
                className="min-w-0 truncate text-ui-caption text-foreground-subtle"
                title={readySummaryTitle}
              >
                {readyInlineSummary}
              </span>
            </>
          ) : null}
        </div>
        <Button
          className="ml-auto h-7 shrink-0 px-2 text-ui-caption text-foreground-subtle hover:text-foreground"
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5" />
          ) : (
            <ChevronRightIcon className="size-3.5" />
          )}
          {text("details")}
        </Button>
      </div>
      {!ready && !cancelled ? (
        <ol className="mt-2 space-y-1" aria-label={text("steps")}>
          {steps.map((step, index) => (
            <li
              key={step}
              className="flex items-center gap-2"
              data-step={step}
              data-state={index < current ? "done" : index === current ? "running" : "pending"}
            >
              {index < current ? (
                <CheckCircle2Icon className="size-4" />
              ) : index === current && !failed ? (
                <LoaderIcon className="size-4 animate-spin" />
              ) : (
                <span className="size-4 rounded-full border border-border" />
              )}
              {text(
                step === "tools" || step === "dependencies"
                  ? step
                  : ((stepKeys as Record<string, string>)[step] ?? step),
              )}
            </li>
          ))}
        </ol>
      ) : cancelled ? (
        <p className="mt-1.5 text-foreground-subtle">
          {managementMode
            ? locale === "zh-CN"
              ? "工作树准备已取消，可继续准备或删除此工作树。"
              : "Worktree preparation was cancelled. You can continue preparation or delete this worktree."
            : text("cancelledDescription")}
        </p>
      ) : null}
      {!ready && toolSource ? (
        <p className="mt-1 text-foreground-subtle">{text(`toolSource.${toolSource}`)}</p>
      ) : null}
      {!ready && hasNoEnvironmentNote ? (
        <p className="mt-1 text-foreground-subtle">{text("noEnvironment")}</p>
      ) : null}
      {expanded ? (
        <div className="mt-2 min-w-0 space-y-1.5 border-t border-border/60 pt-2">
          {ready ? (
            <div className="space-y-0.5 text-ui-caption text-foreground-subtle">
              <p>{text("readyDescription")}</p>
              {toolSource ? <p>{text(`toolSource.${toolSource}`)}</p> : null}
              {hasNoEnvironmentNote ? <p>{text("noEnvironment")}</p> : null}
            </div>
          ) : null}
          {binding ? (
            <p className="break-all font-mono text-ui-xs text-foreground-subtle">
              {binding.checkoutPath}
            </p>
          ) : null}
          {binding?.preparation?.logTruncated ? (
            <p className="text-ui-caption text-foreground-subtle">{text("truncated")}</p>
          ) : null}
          <pre
            className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-background-alt p-2 font-mono text-ui-sm"
            data-testid="worktree-preparation-log"
          >
            {log || text("waiting")}
          </pre>
        </div>
      ) : null}
      {error || binding?.error ? (
        <p role="alert" className="mt-1.5 break-words text-destructive">
          {error ?? binding?.error}
        </p>
      ) : null}
      {cancelling ? (
        <p role="status" className="mt-1.5">
          {text("cancelling")}
        </p>
      ) : null}
      {hasActions ? (
        <div className="mt-2 flex flex-wrap justify-end gap-1">
          {showRetry ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={actionPending}
              onClick={onRetry}
            >
              {text("retry")}
            </Button>
          ) : null}
          {showLocal ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!binding || actionPending || Boolean(cancelling)}
              onClick={onLocal}
            >
              {text("local")}
            </Button>
          ) : null}
          {showCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!binding || actionPending || Boolean(cancelling)}
              onClick={onCancel}
            >
              {text("cancel")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
