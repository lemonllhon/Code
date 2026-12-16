import { legacyRoleRules, prepareModelPlanDraft } from "@lcode/shared";
import { useState } from "react";
import { ArrowLeft, Layers, Plus } from "lucide-react";
import type { AgentSummary, ModelPlan, ModelPlanMutation, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, type Choice, type PlanProps } from "./PlanControls.js";
import { Input } from "@/components/ui/input.js";
import { validateDraft, PlanDraftForm, type PlanDraftMode } from "./PlanDraftForm.js";
import { PlanListCard } from "./PlanListCard.js";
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
      setQuery("");
      setDeleting("");
    } catch (cause) {
      setConflict(String(cause).includes("Model plan conflict"));
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const isProjectContext = navigation.hasOrigin && navigation.scopeKey !== "user";
  const activeId = isProjectContext ? state.projects[navigation.scopeKey] : undefined;
  const { duplicate, invalid } = validateDraft(draft, state, choices);
  const [query, setQuery] = useState("");
  const visiblePlans = state.plans.filter((plan) =>
    plan.name.toLowerCase().includes(query.trim().toLowerCase()),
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
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-ui-sm leading-5 text-foreground-subtle">{t("hint")}</p>
          <PlanReturnButton navigation={navigation} />
        </div>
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Input
              className="min-w-0 flex-1 sm:max-w-72"
              aria-label={t("search")}
              placeholder={t("search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button type="button" size="sm" onClick={openCreateDraft}>
              <Plus aria-hidden="true" />
              {t("new")}
            </Button>
          </div>
          {!visiblePlans.length && <SettingsEmptyState description={t("noResults")} />}
          {visiblePlans.map((plan) => (
            <PlanListCard
              key={plan.id}
              plan={plan}
              choices={choices}
              usedProjects={Object.entries(state.projects)
                .filter(([, id]) => id === plan.id)
                .map(([path]) => path)}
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
