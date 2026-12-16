import type { PlanNavigation } from "./usePlanNavigation.js";
import { useState } from "react";
import type { ModelPlanMutation, ModelPlan, AgentSummary, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Tier,
  validChoice,
  selectStyle,
  usePlanLabels,
  type Choice,
  type PlanProps,
} from "./PlanControls.js";
import { PlanRoles } from "./PlanRoles.js";

export function PlanReturnButton({ navigation }: { navigation: PlanNavigation }) {
  const t = usePlanLabels();
  return (
    <Button type="button" variant="outline" size="sm" onClick={navigation.openSubagents}>
      {t(navigation.hasOrigin ? "back" : "go")}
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
}: PlanProps & {
  choices: Choice[];
  agents: AgentSummary[];
  teams: RoleTeam[];
  navigation: PlanNavigation;
}) {
  const t = usePlanLabels();
  const [draft, setDraft] = useState<Partial<ModelPlan>>();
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
  const duplicate =
    draft?.name &&
    state.plans.some(
      (plan) =>
        plan.id !== draft.id && plan.name.toLowerCase() === draft.name?.trim().toLowerCase(),
    );
  const activeId = state.projects[navigation.scopeKey] ?? state.defaultId;
  const fixedSelections = Object.values(draft?.roleRules ?? {}).flatMap((rule) =>
    rule.mode === "fixed" ? [rule.selection] : [],
  );
  const invalid =
    draft &&
    [
      ...fixedSelections,
      draft.fast,
      draft.balanced,
      draft.deep,
      ...(draft.fallback ? [draft.fallback] : []),
    ].some((value) => !value || !validChoice(choices, value));
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4 text-ui-sm">
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-lg font-semibold">{t("title")}</h2>
          {!draft && <PlanReturnButton navigation={navigation} />}
        </div>
        <p className="text-muted-foreground">{t("hint")}</p>
      </div>
      {error && <p role="alert">{t("error")}</p>}
      {draft ? (
        <div className="space-y-4 rounded-lg border p-4">
          <Input
            maxLength={80}
            aria-label={t("name")}
            placeholder={t("name")}
            value={draft.name ?? ""}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          {duplicate && <p role="alert">{t("duplicate")}</p>}
          <label className="flex flex-wrap items-center gap-2">
            {t("preference")}
            <select
              className={selectStyle}
              value={draft.preference}
              onChange={(e) =>
                setDraft({ ...draft, preference: e.target.value as ModelPlan["preference"] })
              }
            >
              {["economy", "balanced", "quality"].map((mode) => (
                <option key={mode} value={mode}>
                  {t(mode + "Mode")}
                </option>
              ))}
            </select>
          </label>
          <p className="text-ui-xs text-muted-foreground">{t("minimum")}</p>
          {(["fast", "balanced", "deep", "fallback"] as const).map((tier) => (
            <Tier
              key={tier}
              tier={tier}
              value={draft[tier]}
              choices={choices}
              update={(value) => setDraft({ ...draft, [tier]: value })}
            />
          ))}
          <p className="text-ui-xs text-muted-foreground">{t("fallbackHint")}</p>
          <PlanRoles
            agents={agents}
            teams={teams}
            choices={choices}
            rules={draft.roleRules ?? {}}
            onChange={(roleRules) => setDraft({ ...draft, roleRules })}
          />
          <div className="flex gap-2">
            <Button
              disabled={!draft.name?.trim() || Boolean(duplicate) || invalid}
              onClick={() => {
                const { name, fast, balanced, deep, preference } = draft;
                if (name && fast && balanced && deep && preference)
                  void change({
                    type: "save",
                    plan: { ...draft, name, fast, balanced, deep, preference },
                  });
              }}
            >
              {t("save")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setDraft(undefined);
                setError(false);
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <label className="flex flex-wrap items-center gap-2">
            {t("default")}
            <select
              className={selectStyle}
              value={state.defaultId ?? ""}
              onChange={(e) => void change({ type: "default", id: e.target.value || undefined })}
            >
              <option value="">{t("parent")}</option>
              {state.plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
            </select>
          </label>
          {state.plans.map((plan) => {
            const used = Object.entries(state.projects)
              .filter(([, id]) => id === plan.id)
              .map(([path]) => path);
            const locked = state.defaultId === plan.id || used.length > 0;
            return (
              <div
                key={plan.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border p-3"
              >
                <div className="min-w-0 flex-1 basis-56 break-words">
                  <strong>{plan.name}</strong>
                  {activeId === plan.id && (
                    <span className="ml-2 text-ui-caption">{t("current")}</span>
                  )}
                  {plan.roleRules && Object.keys(plan.roleRules).length > 0 && (
                    <p>
                      {t("rules")} · {Object.keys(plan.roleRules).length}
                    </p>
                  )}
                  <p className="text-ui-xs text-muted-foreground">{t(plan.preference + "Mode")}</p>
                  {(["fast", "balanced", "deep", "fallback"] as const).map((tier) => {
                    const selection = plan[tier];
                    if (!selection) return null;
                    return (
                      <div key={tier} className="text-ui-xs">
                        {t(tier)} ·{" "}
                        {[
                          selection.providerId,
                          selection.modelId,
                          selection.options?.reasoningLevel,
                          selection.options?.speed,
                        ]
                          .filter(Boolean)
                          .join(" / ")}
                        {!validChoice(choices, selection) && " · " + t("missing")}
                      </div>
                    );
                  })}
                  {locked && (
                    <p className="text-ui-xs">
                      {t("used")} {used.join(", ")}
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDeleting("");
                    setDraft({ ...structuredClone(plan), id: undefined, name: "" });
                  }}
                >
                  {t("copy")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDraft(plan)}>
                  {t("edit")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() =>
                    deleting === plan.id
                      ? void change({ type: "delete", id: plan.id })
                      : setDeleting(plan.id)
                  }
                >
                  {t(deleting === plan.id ? "confirm" : "delete")}
                </Button>
                {deleting === plan.id && (
                  <Button variant="ghost" onClick={() => setDeleting("")}>
                    {t("cancel")}
                  </Button>
                )}
              </div>
            );
          })}
          {choices.length === 0 && <p>{t("empty")}</p>}
          <Button
            disabled={!choices.length}
            onClick={() => {
              setDeleting("");
              setDraft({
                preference: "balanced",
                fast: choices[0]?.selection,
                balanced: choices[0]?.selection,
                deep: choices[0]?.selection,
              });
            }}
          >
            {t("new")}
          </Button>
        </>
      )}
    </fieldset>
  );
}
