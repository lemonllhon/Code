import { subagentTerminalMessageId } from "../model/agentFailureSummary.js";
import { useState } from "react";
import type { ModelSelection } from "@lcode/shared";
import type { CommandPayloadMap, SubagentRow } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { Tier } from "@/features/settings/model-plans/PlanControls.js";
import { buildPlanChoicesFromView } from "@/features/settings/model-plans/planModelHelpers.js";
import { useDispatchLabels } from "@/features/composer/orchestration/useComposerOrchestration.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";

export { OrchestrationPlanCard } from "./OrchestrationPlanCard.js";

type Context = { context: ConversationRowRenderContext };
type Action = CommandPayloadMap["controlOrchestratedSubagent"]["action"];
type RunningControlMode = "supplement" | "switch" | "stop";

export function OrchestrationRecovery({ row, context }: Context & { row: SubagentRow }) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [runningMode, setRunningMode] = useState<RunningControlMode>("supplement");
  const [selection, select] = useState<ModelSelection>();
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ action: Action; model?: string }>();
  const { orchestration: task, childSessionId } = row;
  const dispatch = context.onControlAssignment;
  const running = row.status === "running";
  if (!dispatch || !task || !childSessionId || (!running && row.status !== "failed")) return null;

  const choices =
    open && context.modelSelectionView
      ? buildPlanChoicesFromView(
          context.modelSelectionView,
          intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
        )
      : [];
  const title = t(running ? "manageTask" : "resumeTask");
  const selectionInvalid =
    !!selection &&
    !choices.some(
      (c) =>
        c.selection.modelId === selection.modelId &&
        c.selection.providerId === selection.providerId,
    );
  const disabled = busy || selectionInvalid;

  // 若存在当前轮完整编排且当前失败项之后仍有后续阶段，允许失败弹窗内一键起草剩余步骤。
  const remainingPlan = (() => {
    const progress = context.turnOrchestrationProgress;
    if (running || !progress || !context.onImportAssignments) return null;
    const entry = progress.byTaskId.get(task.id);
    if (!entry) return null;
    const nextStages = progress.plan.stages.slice(entry.stageIndex + 1);
    return nextStages.length > 0 ? { ...progress.plan, stages: nextStages } : null;
  })();

  async function send(action: Action) {
    if (!task || !childSessionId || !dispatch || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await dispatch({
        agentId: task.agentId,
        childSessionId,
        expectedAttempt: task.attempt,
        action,
        ...((action === "switch" || action === "retry") && selection ? { selection } : {}),
        ...((action === "supplement" || action === "retry") && message.trim()
          ? { message: message.trim() }
          : {}),
      });
      if (ok) {
        setReceipt({ action, model: row.model });
        setOpen(false);
        setMessage("");
        select(undefined);
      } else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        data-testid={"control-" + task.agentId}
        onClick={() => {
          setFailed(false);
          setRunningMode("supplement");
          setOpen(true);
        }}
      >
        {title} · {row.model ?? row.subagentType}
      </Button>
      {receipt && receipt.model === row.model && (
        <span role="status" className="text-ui-sm text-chat-meta">
          {t(receipt.action === "switch" ? "switchSubmitted" : "controlSubmitted")}
        </span>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogContent className="flex min-h-0 max-w-lg flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>
              {title} · {row.subagentType}
            </DialogTitle>
            <DialogDescription>{t("controlWarning")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-3 overflow-auto">
            {row.summaryText ? (
              <div
                className={cn(
                  "rounded-lg border px-2.5 py-2 whitespace-pre-wrap text-ui-xs [overflow-wrap:anywhere]",
                  running
                    ? "border-border/75 bg-surface/50 text-foreground-subtle"
                    : "border-destructive/35 bg-destructive/10 text-destructive",
                )}
              >
                <div className="mb-0.5 font-medium">{t("failureReason")}</div>
                <div>{row.summaryText}</div>
              </div>
            ) : null}

            {running ? (
              <>
                <div
                  role="tablist"
                  className="grid grid-cols-3 gap-1 rounded-lg border border-border/80 bg-surface/60 p-1"
                >
                  {(["supplement", "switch", "stop"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      aria-selected={runningMode === mode}
                      data-testid={`recovery-mode-${mode}`}
                      disabled={busy}
                      onClick={() => setRunningMode(mode)}
                      className={cn(
                        "cursor-pointer rounded-md px-2 py-1.5 text-ui-xs font-medium transition-colors",
                        runningMode === mode
                          ? "bg-popover text-foreground shadow-2xs"
                          : "text-foreground-subtle hover:text-foreground",
                      )}
                    >
                      {t(`mode.${mode}`)}
                    </button>
                  ))}
                </div>

                {runningMode === "supplement" ? (
                  <div className="space-y-2">
                    <p className="text-ui-xs text-foreground-subtle">{t("supplementDesc")}</p>
                    <Textarea
                      aria-label={t("supplement")}
                      placeholder={t("supplement")}
                      disabled={busy}
                      value={message}
                      maxLength={6000}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  </div>
                ) : runningMode === "switch" ? (
                  <div className="space-y-2">
                    <p className="text-ui-xs text-foreground-subtle">{t("switchDesc")}</p>
                    <Tier
                      compact
                      tier="specific"
                      choices={choices}
                      value={selection}
                      update={select}
                      testIdPrefix="recovery"
                      disabled={busy}
                    />
                    {selection ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => select(undefined)}
                      >
                        {t("clearModel")}
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <p className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">
                    {t("stopDesc")}
                  </p>
                )}
              </>
            ) : (
              <>
                <Tier
                  compact
                  tier="specific"
                  choices={choices}
                  value={selection}
                  update={select}
                  testIdPrefix="recovery"
                  disabled={busy}
                />
                {selection ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => select(undefined)}
                  >
                    {t("clearModel")}
                  </Button>
                ) : null}
                <Textarea
                  aria-label={t("supplement")}
                  placeholder={t("supplement")}
                  disabled={busy}
                  value={message}
                  maxLength={6000}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <p className="text-ui-xs text-chat-meta">{t("recoveryHint")}</p>
              </>
            )}

            {failed ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {t("controlUnavailable")}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="flex-wrap justify-between gap-2">
            <div>
              {remainingPlan ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="draft-remaining-steps"
                  disabled={busy}
                  onClick={() => {
                    context.onImportAssignments?.(remainingPlan, true);
                    setOpen(false);
                  }}
                >
                  {t("draftRemainingSteps")}
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {running ? (
                runningMode === "supplement" ? (
                  <Button
                    size="sm"
                    disabled={busy || !message.trim()}
                    data-testid="apply-supplement"
                    onClick={() => void send("supplement")}
                  >
                    {t("supplement")}
                  </Button>
                ) : runningMode === "switch" ? (
                  <Button
                    size="sm"
                    disabled={disabled || !selection}
                    data-testid="apply-switch"
                    onClick={() => void send("switch")}
                  >
                    {t("switchTask")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    data-testid="apply-stop"
                    onClick={() => void send("stop")}
                  >
                    {t("stopTask")}
                  </Button>
                )
              ) : (
                <Button
                  size="sm"
                  disabled={disabled}
                  data-testid="apply-retry"
                  onClick={() => void send("retry")}
                >
                  {t(selection ? "switchRetry" : "retryTask")}
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function SubagentSummary({ row, context }: Context & { row: SubagentRow }) {
  const { intl } = useLCodeIntl();
  const terminalId = subagentTerminalMessageId(row);
  return (
    <>
      <div className="text-ui-sm text-chat-meta">
        {row.subagentType} · {terminalId ? intl.formatMessage({ id: terminalId }) : row.status}
        {!terminalId && row.summaryText ? " — " + row.summaryText : ""}
      </div>
      {row.orchestration && (
        <OrchestrationRecovery context={context} row={row} key={row.orchestration.attempt} />
      )}
    </>
  );
}
