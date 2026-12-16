import { legacyRoleRules, prepareModelPlanDraft } from "@lcode/shared";
import { useState } from "react";
import { ArrowLeft, Folder, Layers, Plus } from "lucide-react";
import type { AgentSummary, ModelPlan, ModelPlanMutation, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { WorkspacePlanPicker } from "./WorkspacePlanPicker.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, validChoice, type Choice, type PlanProps } from "./PlanControls.js";
import { PlanDraftForm, type PlanDraftMode } from "./PlanDraftForm.js";
import { PlanListCard } from "./PlanListCard.js";
import { formatWorkspaceLabel } from "./planModelHelpers.js";
import type { PlanNavigation } from "./usePlanNavigation.js";

export function PlanReturnButton({ navigation }: { navigation: PlanNavigation }) {
  const t = usePlanLabels();
  return (
    <Button type="button" variant="outline" size="sm" onClick={navigation.openSubagents}>
      <ArrowLeft className="size-3.5" aria-hidden="true" />
      <span>{t(navigation.hasOrigin ? "back" : "go")}</span>
    </Button>
  );
}

export function PlanEditor({
  state,
  onChange,
  choices,
  agents,
  teams,
  navigation,
  projectLabels,
  workspacePath,
  workspaceIdentity,
}: PlanProps & {
  choices: Choice[];
  agents: AgentSummary[];
  teams: RoleTeam[];
  navigation: PlanNavigation;
  workspacePath?: string;
  workspaceIdentity?: string;
  projectLabels?: ReadonlyMap<string, string>;
}) {
  const t = usePlanLabels();
  const [draft, setDraft] = useState<Partial<ModelPlan>>();
  const [draftMode, setDraftMode] = useState<PlanDraftMode>("create");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [binding, setBinding] = useState<{ expectedId?: string }>();
  const legacy = legacyRoleRules(agents, state.inherit);
  const [deleting, setDeleting] = useState("");

  async function change(action: ModelPlanMutation) {
    setBusy(true);
    setError(false);
    try {
      await onChange(action);
      setDraft(undefined);
      setDeleting("");
    } catch (cause) {
      setConflict(String(cause).includes("Model plan conflict"));
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const duplicate = Boolean(
    draft?.name &&
    state.plans.some(
      (plan) =>
        plan.id !== draft.id && plan.name.toLowerCase() === draft.name?.trim().toLowerCase(),
    ),
  );
  const isProjectContext = navigation.scopeKey !== "user";
  const activeId = isProjectContext ? state.projects[navigation.scopeKey] : undefined;
  const fixedSelections = Object.values(draft?.roleRules ?? {}).flatMap((rule) =>
    rule.mode === "fixed" ? [rule.selection, ...(rule.fallback ? [rule.fallback] : [])] : [],
  );
  const invalid = Boolean(
    draft &&
    [
      ...fixedSelections,
      ...(draft.defaultModel ? [draft.defaultModel] : []),
      ...(draft.fallback ? [draft.fallback] : []),
    ].some((value) => !value || !validChoice(choices, value)),
  );

  function openCreateDraft() {
    setDeleting("");
    setError(false);
    setBinding(undefined);
    setConflict(false);
    setDraftMode("create");
    setDraft({});
  }

  function openEditDraft(plan: ModelPlan) {
    setDeleting("");
    setError(false);
    setBinding(undefined);
    setConflict(false);
    setDraftMode("edit");
    setDraft(prepareModelPlanDraft(plan, agents));
  }

  function openCopyDraft(plan: ModelPlan) {
    setDeleting("");
    setError(false);
    setBinding(undefined);
    setConflict(false);
    setDraftMode("copy");
    setDraft({ ...prepareModelPlanDraft(plan, agents), id: undefined, name: "" });
  }

  function handleSaveDraft() {
    if (!draft) return;
    const { name } = draft;
    if (name?.trim() && !invalid && !duplicate) {
      void change({
        type: "save",
        ...(binding
          ? {
              bind: {
                workspacePath: workspacePath || navigation.scopeKey,
                workspaceIdentity,
                expectedId: binding.expectedId,
              },
            }
          : {}),
        plan: { ...draft, name: name.trim() },
      });
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      <div className="space-y-3">
        {isProjectContext ? (
          <SettingsNotice
            tone="info"
            role="status"
            icon={<Folder className="size-4" aria-hidden="true" />}
            title={t("contextProject", {
              project: formatWorkspaceLabel(navigation.scopeKey, projectLabels),
            })}
            action={<PlanReturnButton navigation={navigation} />}
          >
            <WorkspacePlanPicker
              key={navigation.scopeKey}
              state={state}
              workspacePath={workspacePath || navigation.scopeKey}
              workspaceIdentity={workspaceIdentity}
              testId="context-plan-select"
              onChange={onChange}
            />
          </SettingsNotice>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 text-ui-sm leading-5 text-foreground-subtle">
              {t("hint")}
            </p>
            <PlanReturnButton navigation={navigation} />
          </div>
        )}
      </div>
      {Object.keys(legacy).length > 0 && (
        <SettingsNotice
          tone="info"
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                openCreateDraft();
                setDraft({ roleRules: legacy });
                if (isProjectContext) setBinding({ expectedId: activeId });
              }}
            >
              {t(isProjectContext ? "importBind" : "import")}
            </Button>
          }
        >
          {t("legacyHint", { count: Object.keys(legacy).length })}
        </SettingsNotice>
      )}
      {error && !draft ? (
        <SettingsNotice tone="destructive" role="alert">
          {t("error")}
        </SettingsNotice>
      ) : null}

      {draft ? (
        <PlanDraftForm
          draft={draft}
          busy={busy}
          error={error}
          conflict={conflict}
          usage={
            draft.id ? Object.values(state.projects).filter((id) => id === draft.id).length : 0
          }
          onPrivateCopy={
            isProjectContext && draft.id
              ? () => {
                  setBinding({ expectedId: activeId });
                  setDraftMode("copy");
                  setError(false);
                  setDraft({ ...draft, id: undefined, revision: undefined, name: "" });
                }
              : undefined
          }
          draftMode={draftMode}
          duplicate={duplicate}
          invalid={invalid}
          choices={choices}
          agents={agents}
          teams={teams}
          onDraftChange={setDraft}
          binding={!!binding}
          onSave={handleSaveDraft}
          onCancel={() => {
            setDraft(undefined);
            setError(false);
          }}
        />
      ) : null}
      {choices.length === 0 ? (
        <SettingsNotice tone="warning" role="status">
          {t("empty")}
        </SettingsNotice>
      ) : null}

      {state.plans.length === 0 ? (
        <SettingsEmptyState
          icon={<Layers />}
          title={t("noPlansTitle")}
          description={t("noPlansDescription")}
          action={
            <Button type="button" onClick={openCreateDraft}>
              <Plus className="size-4" aria-hidden="true" />
              <span>{t("new")}</span>
            </Button>
          }
        />
      ) : (
        <div className="space-y-3" data-testid="model-plans-list">
          <div className="flex justify-end">
            <Button type="button" size="sm" onClick={openCreateDraft}>
              <Plus aria-hidden="true" />
              {t("new")}
            </Button>
          </div>
          {state.plans.map((plan) => (
            <PlanListCard
              key={plan.id}
              plan={plan}
              choices={choices}
              usedProjects={Object.entries(state.projects)
                .filter(([, id]) => id === plan.id)
                .map(([path]) => path)}
              isCurrentForContext={activeId === plan.id}
              deleting={deleting === plan.id}
              projectLabels={projectLabels}
              onCopy={() => openCopyDraft(plan)}
              onEdit={() => openEditDraft(plan)}
              onRequestDelete={() => setDeleting(plan.id)}
              onCancelDelete={() => setDeleting("")}
              onChange={change}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}
