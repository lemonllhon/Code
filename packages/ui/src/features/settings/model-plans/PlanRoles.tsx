import { useState } from "react";
import type { AgentSummary, ModelPlanRoleRule, RoleTeam } from "@lcode/shared";
import { defaultRoleTeams, findSpecialistRolePreset } from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Tier, selectStyle, usePlanLabels, validChoice, type Choice } from "./PlanControls.js";

type Rules = Record<string, ModelPlanRoleRule>;
const presets = defaultRoleTeams();
const strategies = ["default", "smart", "fast", "balanced", "deep", "parent", "fixed"] as const;

function RulePicker({
  label,
  rule,
  choices,
  update,
}: {
  label: string;
  rule?: ModelPlanRoleRule;
  choices: Choice[];
  update: (rule?: ModelPlanRoleRule) => void;
}) {
  const t = usePlanLabels();
  return (
    <>
      <select
        aria-label={label}
        className={selectStyle}
        value={rule?.mode ?? "default"}
        onChange={(event) => {
          const mode = strategies.find((value) => value === event.target.value);
          if (!mode || mode === "default") update();
          else if (mode === "fixed") {
            const selection = choices[0]?.selection;
            if (selection) update({ mode, selection });
          } else update({ mode });
        }}
      >
        {strategies.map((mode) => (
          <option key={mode} value={mode} disabled={mode === "fixed" && !choices.length}>
            {t(mode === "default" ? "original" : mode === "fixed" ? "specific" : mode)}
          </option>
        ))}
      </select>
      {rule?.mode === "parent" && (
        <select
          aria-label={t("reasoningLevel")}
          className={selectStyle}
          value={rule.reasoningLevel ?? ""}
          onChange={(event) =>
            update({ mode: "parent", reasoningLevel: event.target.value || undefined })
          }
        >
          <option value="">{t("level")}</option>
          {[
            ...new Set([
              ...choices.flatMap((choice) => choice.reasoningLevel),
              ...(rule.reasoningLevel ? [rule.reasoningLevel] : []),
            ]),
          ].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      )}
      {rule?.mode === "fixed" && (
        <Tier
          tier="specific"
          choices={choices}
          value={rule.selection}
          update={(selection) => selection && update({ mode: "fixed", selection })}
        />
      )}
    </>
  );
}

export function PlanRoles({
  agents,
  teams,
  rules,
  choices,
  onChange,
}: {
  agents: AgentSummary[];
  teams: RoleTeam[];
  rules: Rules;
  choices: Choice[];
  onChange: (rules: Rules) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const t = usePlanLabels();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [batch, setBatch] = useState<ModelPlanRoleRule>();
  const team = teams.find((item) => item.id === filter);
  const catalog = new Map(agents.map((agent) => [agent.id, agent]));
  const ids = [...new Set([...catalog.keys(), ...Object.keys(rules)])].filter((id) => {
    const agent = catalog.get(id);
    return (
      !team || (agent && team.roles.some((name) => name.toLowerCase() === agent.name.toLowerCase()))
    );
  });
  const targets = ids.filter((id) => selected.includes(id));
  function apply(keys: string[], rule?: ModelPlanRoleRule) {
    const next = { ...rules };
    for (const id of keys) {
      if (rule) next[id] = rule;
      else delete next[id];
    }
    onChange(next);
  }
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="font-medium">{t("rules")}</h3>
      <p className="text-ui-caption text-foreground-subtle">{t("priority")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t("filter")}
          className={selectStyle}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setSelected([]);
          }}
        >
          <option value="">{t("all")}</option>
          {teams.map((item) => (
            <option value={item.id} key={item.id}>
              {presets.some((preset) => preset.id === item.id && preset.name === item.name)
                ? intl.formatMessage({ id: "settings.teams." + item.id })
                : item.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2">
          <Checkbox
            disabled={!ids.length}
            checked={!!ids.length && targets.length === ids.length}
            onCheckedChange={(checked) => setSelected(checked ? ids : [])}
          />
          {t("allVisible")}
        </label>
      </div>
      {targets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
          <span>
            {t("batch")} · {targets.length}
          </span>
          <RulePicker label={t("batch")} rule={batch} choices={choices} update={setBatch} />
          <Button
            type="button"
            size="sm"
            disabled={batch?.mode === "fixed" && !validChoice(choices, batch.selection)}
            onClick={() => {
              apply(targets, batch);
              setSelected([]);
            }}
          >
            {t("apply")}
          </Button>
        </div>
      )}
      <div className="divide-y divide-border">
        {ids.map((id) => {
          const agent = catalog.get(id);
          const preset =
            agent?.source === "built-in" ? findSpecialistRolePreset(agent.name) : undefined;
          const name = preset
            ? locale.startsWith("zh")
              ? preset.labelZh
              : preset.labelEn
            : (agent?.name ?? id);
          return (
            <div
              key={id}
              data-testid={"plan-role-" + id}
              className="flex min-w-0 flex-wrap items-center gap-2 py-2"
            >
              <label className="flex min-w-0 flex-1 basis-36 items-center gap-2">
                <Checkbox
                  checked={selected.includes(id)}
                  onCheckedChange={(checked) =>
                    setSelected(
                      checked ? [...selected, id] : selected.filter((item) => item !== id),
                    )
                  }
                />
                <span className="break-all">
                  {name}
                  {!agent?.enabled && intl.formatMessage({ id: "settings.teams.inactive" })}
                </span>
              </label>
              <RulePicker
                label={name}
                rule={rules[id]}
                choices={choices}
                update={(rule) => apply([id], rule)}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
