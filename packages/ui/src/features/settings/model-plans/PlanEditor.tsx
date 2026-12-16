import { useState } from "react";
import { ArrowLeft, Folder, Layers, Plus, Sparkles } from "lucide-react";
import type { AgentSummary, ModelPlan, ModelPlanMutation, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, validChoice, type Choice, type PlanProps } from "./PlanControls.js";
import { PlanDraftForm, type PlanDraftMode, type PlanEditorTab } from "./PlanDraftForm.js";
import { PlanListCard } from "./PlanListCard.js";
import { formatWorkspaceLabel } from "./planModelHelpers.js";
import type { PlanNavigation } from "./usePlanNavigation.js";

const DEFAULT_INHERIT_PARENT = "__inherit_parent__";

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
}: PlanProps & {
  choices: Choice[];
  agents: AgentSummary[];
  teams: RoleTeam[];
  navigation: PlanNavigation;
  projectLabels?: ReadonlyMap<string, string>;
}) {
  const t = usePlanLabels();
  const [draft, setDraft] = useState<Partial<ModelPlan>>();
  const [draftMode, setDraftMode] = useState<PlanDraftMode>("create");
  const [editorTab, setEditorTab] = useState<PlanEditorTab>("basics");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [deleting, setDeleting] = useState("");

  async function change(action: ModelPlanMutation) {
    setBusy(true);
    setError(false);
    try {
      await onChange(action);
      setDraft(undefined);
      setDeleting("");
    } catch {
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
  const activeId = state.projects[navigation.scopeKey] ?? state.defaultId;
  const activePlan = state.plans.find((plan) => plan.id === activeId);
  const fixedSelections = Object.values(draft?.roleRules ?? {}).flatMap((rule) =>
    rule.mode === "fixed" ? [rule.selection] : [],
  );
  const invalid = Boolean(
    draft &&
    [
      ...fixedSelections,
      draft.fast,
      draft.balanced,
      draft.deep,
      ...(draft.fallback ? [draft.fallback] : []),
    ].some((value) => !value || !validChoice(choices, value)),
  );

  function openCreateDraft() {
    setDeleting("");
    setError(false);
    setDraftMode("create");
    setEditorTab("basics");
    setDraft({
      preference: "balanced",
      fast: choices[0]?.selection,
      balanced: choices[0]?.selection,
      deep: choices[0]?.selection,
    });
  }

  function openEditDraft(plan: ModelPlan) {
    setDeleting("");
    setError(false);
    setDraftMode("edit");
    setEditorTab("basics");
    setDraft(structuredClone(plan));
  }

  function openCopyDraft(plan: ModelPlan) {
    setDeleting("");
    setError(false);
    setDraftMode("copy");
    setEditorTab("basics");
    setDraft({ ...structuredClone(plan), id: undefined, name: "" });
  }

  function handleSaveDraft() {
    if (!draft) return;
    const { name, fast, balanced, deep, preference } = draft;
    if (name && fast && balanced && deep && preference) {
      void change({
        type: "save",
        plan: { ...draft, name: name.trim(), fast, balanced, deep, preference },
      });
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      {!draft ? (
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
              {t("contextEffective", { plan: activePlan?.name ?? t("parent") })}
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
      ) : null}

      {error ? (
        <SettingsNotice tone="destructive" role="alert">
          {t("error")}
        </SettingsNotice>
      ) : null}

      {draft ? (
        <PlanDraftForm
          draft={draft}
          draftMode={draftMode}
          editorTab={editorTab}
          duplicate={duplicate}
          invalid={invalid}
          choices={choices}
          agents={agents}
          teams={teams}
          onTabChange={setEditorTab}
          onDraftChange={setDraft}
          onSave={handleSaveDraft}
          onCancel={() => {
            setDraft(undefined);
            setError(false);
          }}
        />
      ) : (
        <>
          <SettingsGroupCard
            icon={<Sparkles />}
            title={t("default")}
            description={t("defaultDescription")}
            action={
              <Button type="button" size="sm" disabled={!choices.length} onClick={openCreateDraft}>
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{t("new")}</span>
              </Button>
            }
          >
            <SettingsRow
              controlLayout="wide"
              label={t("default")}
              control={
                <Select
                  value={state.defaultId ?? DEFAULT_INHERIT_PARENT}
                  onValueChange={(nextValue) =>
                    void change({
                      type: "default",
                      id: nextValue === DEFAULT_INHERIT_PARENT ? undefined : nextValue,
                    })
                  }
                >
                  <SelectTrigger
                    size="lg"
                    aria-label={t("default")}
                    data-testid="global-default-plan-select"
                    className="w-full min-w-0 sm:min-w-60"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value={DEFAULT_INHERIT_PARENT}>{t("parent")}</SelectItem>
                    {state.plans.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id}>
                        {plan.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
          </SettingsGroupCard>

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
                <Button type="button" disabled={!choices.length} onClick={openCreateDraft}>
                  <Plus className="size-4" aria-hidden="true" />
                  <span>{t("new")}</span>
                </Button>
              }
            />
          ) : (
            <div className="space-y-3" data-testid="model-plans-list">
              {state.plans.map((plan) => (
                <PlanListCard
                  key={plan.id}
                  plan={plan}
                  choices={choices}
                  usedProjects={Object.entries(state.projects)
                    .filter(([, id]) => id === plan.id)
                    .map(([path]) => path)}
                  isDefault={state.defaultId === plan.id}
                  isCurrentForContext={activeId === plan.id}
                  isProjectContext={isProjectContext}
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
        </>
      )}
    </fieldset>
  );
}
