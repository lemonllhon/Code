import { useState } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import type { ModelSelection } from "@lcode/shared";
import type { OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog.js";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
  SelectItem,
} from "@/components/ui/select.js";
import { Tier } from "@/features/settings/model-plans/PlanControls.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";
import { WorkflowFields, readArgs, type ActorDraft } from "./WorkflowFields.js";

interface Props {
  control: ComposerOrchestration;
  editor: NonNullable<ComposerOrchestration["editor"]>;
}

export function TaskEditor({ control, editor }: Props) {
  const t = useDispatchLabels();
  const { item, stage, parallel } = editor;
  const [kind, setKind] = useState(item.kind);
  const [task, setTask] = useState(item.task);
  const [role, setRole] = useState(item.role);
  const [selection, setSelection] = useState(item.selection);
  const [fallback, setFallback] = useState(item.fallback);
  const [retries, setRetries] = useState(item.retries);
  const [advancedOpen, setAdvancedOpen] = useState(
    () => Boolean(item.fallback) || (item.retries ?? 0) > 0,
  );
  const [name, setName] = useState(item.workflow?.name);
  const [workflowModel, setWorkflowModel] = useState(item.workflow?.selection);
  const [argsText, setArgsText] = useState(
    item.workflow?.args ? JSON.stringify(item.workflow.args, null, 2) : "",
  );
  const [actors, setActors] = useState<ActorDraft[]>(
    () => item.workflow?.actors?.map((actor, index) => ({ ...actor, key: String(index) })) ?? [],
  );
  const actorsWithModels = actors.flatMap((actor) =>
    actor.selection ? [{ name: actor.name.trim(), selection: actor.selection }] : [],
  );
  const actorsValid =
    actors.every((a) => a.name.trim() && a.selection) &&
    new Set(actors.map((a) => a.name.trim())).size === actors.length;
  const args = readArgs(argsText);
  const candidate: OrchestrationTask = {
    kind,
    id: item.id,
    task: task.trim(),
    ...(kind === "agent"
      ? {
          ...(role ? { role } : {}),
          ...(selection ? { selection } : {}),
          ...(fallback && selection ? { fallback } : {}),
          ...(retries !== undefined ? { retries } : {}),
        }
      : {}),
    ...(kind === "workflow"
      ? {
          workflow: {
            ...(name ? { name } : {}),
            ...(args ? { args } : {}),
            ...(workflowModel ? { selection: workflowModel } : {}),
            ...(actorsWithModels.length ? { actors: actorsWithModels } : {}),
          },
        }
      : {}),
  };
  const problem =
    editor.original !== control.plan
      ? "stale"
      : kind === "workflow" && args === null
        ? "badArgs"
        : kind === "workflow" && !actorsValid
          ? "invalidActor"
          : task.trim() && !control.preview(candidate)
            ? "unavailable"
            : undefined;
  const canMain =
    !parallel ||
    !control.plan?.stages[stage]?.some((other) => other.kind === "main" && other.id !== item.id);
  const kinds: OrchestrationTask["kind"][] = ["main", "agent", "workflow"];
  const options = kinds.filter(
    (k) =>
      k === kind ||
      (!editor.entire && (k !== "workflow" || control.workflows) && (k !== "main" || canMain)),
  );
  const editing = control.tasks.some((row) => row.id === item.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) control.close();
      }}
    >
      <DialogContent className="flex min-h-0 max-w-lg flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t(editor.entire ? "entire" : editing ? "edit" : "add")}</DialogTitle>
          <DialogDescription className="text-ui-sm">
            {t(kind === "main" ? "mainHint" : kind === "workflow" ? "workflowHint" : "agentPlan")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {options.length > 1 ? (
            <div role="group" aria-label={t("executor")} className="flex flex-wrap gap-1">
              {options.map((k) => (
                <Button
                  key={k}
                  type="button"
                  size="lg"
                  variant={k === kind ? "secondary" : "ghost"}
                  aria-pressed={k === kind}
                  data-testid={"orchestration-kind-" + k}
                  onClick={() => setKind(k)}
                >
                  {t(k)}
                </Button>
              ))}
            </div>
          ) : null}
          <label className="block space-y-1 text-ui-base">
            <span>{t("task")}</span>
            <Textarea
              className="max-h-44 rounded-lg"
              maxLength={6000}
              value={task}
              data-testid="orchestration-task"
              onChange={(event) => setTask(event.target.value)}
            />
          </label>
          {kind !== "main" && !control.choices.length ? (
            <ModelReadNotice control={control} />
          ) : null}
          {kind === "agent" ? (
            <>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-base">{t("role")}</span>
                  {control.roleError || (!control.loadingRoles && !control.roles.size) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void control.refreshRoles()}
                    >
                      {t("refresh")}
                    </Button>
                  ) : null}
                </div>
                <Select
                  value={role ?? "__automatic__"}
                  onValueChange={(next) => setRole(next === "__automatic__" ? undefined : next)}
                >
                  <SelectTrigger
                    className="w-full min-w-0 rounded-lg"
                    aria-label={t("role")}
                    data-testid="orchestration-role"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="__automatic__">{t("autoRole")}</SelectItem>
                    {role && !control.roles.has(role) ? (
                      <SelectItem value={role} disabled>
                        {role} · {t("missing")}
                      </SelectItem>
                    ) : null}
                    {[...control.roles].map(([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label === id ? id : label + " · " + id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!control.roles.size ? (
                  <p className="text-ui-sm text-foreground-subtle">
                    {t(control.loadingRoles ? "loading" : "noRoles")}
                  </p>
                ) : null}
              </div>
              <AssignmentModel
                control={control}
                selection={selection}
                label={t("model")}
                testId="orchestration-primary"
                update={(value) => {
                  setSelection(value);
                  if (!value) setFallback(undefined);
                }}
              />
              <div className="rounded-xl border border-border/75 bg-surface/40 p-2">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  data-testid="orchestration-advanced-toggle"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-ui-sm font-medium text-foreground-subtle hover:text-foreground"
                >
                  <span>{t("advancedOptions")}</span>
                  {advancedOpen ? (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                </button>
                {advancedOpen ? (
                  <div className="mt-2.5 space-y-3 border-t border-border/60 pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ui-base">{t("retries")}</span>
                      <Select
                        value={String(retries ?? 0)}
                        onValueChange={(value) => setRetries(Number(value))}
                      >
                        <SelectTrigger
                          aria-label={t("retries")}
                          data-testid="orchestration-retries"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper">
                          {[0, 1, 2, 3, 4, 5].map((n) => (
                            <SelectItem key={n} value={String(n)}>
                              {n}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {selection ? (
                      <div className="space-y-1">
                        <AssignmentModel
                          control={control}
                          selection={fallback}
                          label={t("fallback")}
                          testId="orchestration-fallback"
                          update={setFallback}
                        />
                        <p className="text-ui-sm text-foreground-subtle">{t("fallbackHint")}</p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          {kind === "workflow" ? (
            <>
              <WorkflowFields
                control={control}
                name={name}
                setName={setName}
                argsText={argsText}
                setArgsText={setArgsText}
                actors={actors}
                setActors={setActors}
              />
              <AssignmentModel
                control={control}
                selection={workflowModel}
                label={t("workflowModel")}
                update={setWorkflowModel}
                testId="orchestration-flow-model"
              />
            </>
          ) : null}
        </DialogBody>
        {problem ? (
          <p role="alert" className="text-ui-sm text-warning">
            {t(problem)}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" onClick={control.close}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={!task.trim() || !!problem}
            onClick={() => control.commit(candidate)}
            data-testid="orchestration-save"
          >
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelReadNotice({ control }: { control: ComposerOrchestration }) {
  const { intl } = useLCodeIntl();
  const { modelSelectionState: state, modelSelectionReload: reload } = control.scope;
  if (state.status === "error" && reload) {
    return (
      <Button
        type="button"
        variant="ghost"
        onClick={reload}
        className="text-warning"
        data-testid="orchestration-model-reload"
      >
        {intl.formatMessage({ id: "chat.toolbar.model.loadFailedRetry" })}
      </Button>
    );
  }
  const id =
    state.status === "loading"
      ? "chat.orchestration.loading"
      : state.status === "unavailable"
        ? state.reason === "remote-waiting"
          ? "chat.toolbar.model.remoteWaiting"
          : "chat.toolbar.model.targetMissing"
        : "chat.toolbar.model.empty";
  return (
    <p role="status" className="text-ui-sm text-foreground-subtle">
      {intl.formatMessage({ id })}
    </p>
  );
}

function AssignmentModel({
  control,
  selection,
  update,
  label,
  testId,
}: {
  control: ComposerOrchestration;
  selection?: ModelSelection;
  update: (next?: ModelSelection) => void;
  label: string;
  testId: string;
}) {
  const t = useDispatchLabels();
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-ui-base">
        <span>{label}</span>
        {selection ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            aria-label={t("clearModel") + " · " + label}
            onClick={() => update()}
          >
            <X />
          </Button>
        ) : null}
      </div>
      <Tier
        compact
        tier="specific"
        choices={control.choices}
        value={selection}
        update={update}
        testIdPrefix={testId}
      />
    </div>
  );
}
