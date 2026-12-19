import { subagentTerminalMessageId } from "../model/agentFailureSummary.js";
import { useState } from "react";
import type { ModelSelection } from "@lcode/shared";
import type {
  CommandPayloadMap,
  SubagentRow,
  TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";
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
import { Tier } from "@/features/settings/model-plans/PlanControls.js";
import { buildPlanChoicesFromView } from "@/features/settings/model-plans/planModelHelpers.js";
import { useDispatchLabels } from "@/features/composer/orchestration/useComposerOrchestration.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";

function modelLabel(selection?: ModelSelection) {
  return [
    selection?.providerId,
    selection?.modelId,
    selection?.options?.reasoningLevel,
    selection?.options?.speed,
  ]
    .filter(Boolean)
    .join(" · ");
}
type Context = { context: ConversationRowRenderContext };
export function OrchestrationPlanCard({
  context,
  plan,
  proposal,
}: Context & { plan: TaskOrchestration; proposal?: boolean }) {
  const t = useDispatchLabels();
  const [replace, setReplace] = useState<TaskOrchestration>();
  const [imported, setImported] = useState(false);
  const count = plan.stages.flat().length;
  if (!count) return <div className="text-ui-sm text-chat-meta">{t("emptyTitle")}</div>;
  function load(next: TaskOrchestration, overwrite = false) {
    const ok = context.onImportAssignments?.(next, overwrite);
    setImported(!!ok);
    setReplace(ok ? undefined : next);
  }
  return (
    <details
      open={proposal}
      className="my-2 w-full min-w-0 rounded-lg border border-subtle p-2 text-ui-sm"
    >
      <summary className="cursor-pointer font-medium">{t("count", { count })}</summary>
      <ol className="mt-2 space-y-2">
        {plan.stages.map((stage, index) => (
          <li key={stage[0]!.id} className="min-w-0 border-l pl-2">
            <div className="flex flex-wrap items-center gap-2 text-chat-meta">
              {plan.mode === "auto" ? t("auto") : t("stage", { index: index + 1 })}
              {index > 0 && plan.mode === "steps" && context.onImportAssignments && (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid={"continue-" + stage[0]!.id}
                  onClick={() => load({ ...plan, stages: plan.stages.slice(index) })}
                >
                  {t("fromHere")}
                </Button>
              )}
            </div>
            {stage.map((item) => {
              const selection = item.selection ?? item.workflow?.selection;
              return (
                <div key={item.id} className="my-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <span className="font-medium">
                    {[item.role ?? item.workflow?.name ?? t(item.kind), modelLabel(selection)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <div>{item.task}</div>
                  {item.retries !== undefined && (
                    <div className="text-chat-meta">
                      {t("retries")} · {item.retries}
                    </div>
                  )}
                  {item.fallback && (
                    <div className="text-chat-meta">
                      {t("fallback")} · {modelLabel(item.fallback)}
                    </div>
                  )}
                  {item.workflow?.actors?.map((actor) => (
                    <div key={actor.name} className="text-chat-meta">
                      {actor.name} · {modelLabel(actor.selection)}
                    </div>
                  ))}
                  {item.workflow?.args && (
                    <div className="text-chat-meta">
                      {t("workflowArgs")} · {JSON.stringify(item.workflow.args)}
                    </div>
                  )}
                </div>
              );
            })}
          </li>
        ))}
      </ol>
      {context.onImportAssignments && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {replace ? (
            <>
              <Button size="sm" onClick={() => load(replace, true)}>
                {t("replacePlan")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setReplace(undefined)}>
                {t("cancel")}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              data-testid="import-assignments"
              onClick={() => load(plan)}
            >
              {t(proposal ? "importProposal" : "reusePlan")}
            </Button>
          )}
          {imported && <span role="status">{t("drafted")}</span>}
        </div>
      )}
    </details>
  );
}
type Action = CommandPayloadMap["controlOrchestratedSubagent"]["action"];
export function OrchestrationRecovery({ row, context }: Context & { row: SubagentRow }) {
  const t = useDispatchLabels();
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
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
  const disabled =
    busy ||
    (!!selection &&
      !choices.some(
        (c) =>
          c.selection.modelId === selection.modelId &&
          c.selection.providerId === selection.providerId,
      ));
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
            <div className="whitespace-pre-wrap text-ui-sm [overflow-wrap:anywhere]">
              {row.summaryText}
            </div>
            <Tier
              compact
              tier="specific"
              choices={choices}
              value={selection}
              update={select}
              testIdPrefix="recovery"
              disabled={busy}
            />
            {selection && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => select(undefined)}>
                {t("clearModel")}
              </Button>
            )}
            <Textarea
              aria-label={t("supplement")}
              placeholder={t("supplement")}
              disabled={busy}
              value={message}
              maxLength={6000}
              onChange={(e) => setMessage(e.target.value)}
            />
            {!running && <p className="text-ui-sm text-chat-meta">{t("recoveryHint")}</p>}
            {failed && (
              <p role="alert" className="text-ui-sm text-destructive">
                {t("controlUnavailable")}
              </p>
            )}
          </DialogBody>
          <DialogFooter className="flex-wrap gap-2">
            {running ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  data-testid="apply-stop"
                  onClick={() => void send("stop")}
                >
                  {t("stopTask")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !message.trim() || !!selection}
                  data-testid="apply-supplement"
                  onClick={() => void send("supplement")}
                >
                  {t("supplement")}
                </Button>
                <Button
                  size="sm"
                  disabled={disabled || !selection || !!message.trim()}
                  data-testid="apply-switch"
                  onClick={() => void send("switch")}
                >
                  {t("switchTask")}
                </Button>
              </>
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
