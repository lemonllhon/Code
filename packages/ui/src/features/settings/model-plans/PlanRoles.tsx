import { useMemo, useState } from "react";
import { Filter, Layers2, X } from "lucide-react";
import {
  planRuleIds,
  type AgentSummary,
  type ModelPlanRoleRule,
  type RoleTeam,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { usePlanLabels, validChoice, type Choice } from "./PlanControls.js";
import { RuleLinkedDetails, RuleStrategyControl } from "./PlanRoleRuleFields.js";
import { resolvePlanAgentDisplayName, resolvePlanTeamDisplayName } from "./planModelHelpers.js";

type Rules = Record<string, ModelPlanRoleRule>;
const ALL_TEAMS_VALUE = "__all_teams__";

export function PlanRoles({
  agents,
  projectOnly = false,
  teams,
  rules,
  choices,
  onChange,
}: {
  agents: AgentSummary[];
  projectOnly?: boolean;
  teams: RoleTeam[];
  rules: Rules;
  choices: Choice[];
  onChange: (rules: Rules) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const t = usePlanLabels();
  const [filter, setFilter] = useState(ALL_TEAMS_VALUE);
  const [selected, setSelected] = useState<string[]>(() =>
    projectOnly ? agents.map((agent) => agent.id) : [],
  );
  const [batch, setBatch] = useState<ModelPlanRoleRule>();
  const team = filter === ALL_TEAMS_VALUE ? undefined : teams.find((item) => item.id === filter);
  const catalog = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);

  const ids = useMemo(
    () =>
      [...new Set([...catalog.keys(), ...(projectOnly ? [] : Object.keys(rules))])].filter((id) => {
        const agent = catalog.get(id);
        return (
          !team ||
          (agent && team.roles.some((name) => name.toLowerCase() === agent.name.toLowerCase()))
        );
      }),
    [catalog, rules, team, projectOnly],
  );
  const targets = ids.filter((id) => selected.includes(id));
  const configuredCount = projectOnly
    ? ids.filter((id) => rules[id]).length
    : Object.keys(rules).length;

  function apply(keys: string[], rule?: ModelPlanRoleRule) {
    const next = { ...rules };
    for (const id of keys) {
      if (rule) next[id] = rule;
      else delete next[id];
    }
    onChange(next);
  }

  return (
    <section className="min-w-0 space-y-3" data-testid="plan-roles-section">
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {t(projectOnly ? "projectPriority" : "priority")}
      </p>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/80 bg-surface/40 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Filter className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
          <Select
            value={filter}
            onValueChange={(nextFilter) => {
              setFilter(nextFilter);
              setSelected([]);
            }}
          >
            <SelectTrigger
              size="default"
              aria-label={t("filter")}
              data-testid="plan-roles-team-filter"
              className="min-w-36 max-w-full text-ui-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={ALL_TEAMS_VALUE}>{t("all")}</SelectItem>
              {teams.map((item) => (
                <SelectItem value={item.id} key={item.id}>
                  {resolvePlanTeamDisplayName(item, intl)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {configuredCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="plan-roles-clear-all"
              onClick={() => (projectOnly ? apply(ids) : onChange({}))}
              className="text-foreground-subtle hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
              <span>{t("clearAllRules")}</span>
            </Button>
          ) : null}
          <label className="inline-flex cursor-pointer items-center gap-2 text-ui-sm text-foreground">
            <Checkbox
              disabled={!ids.length}
              checked={Boolean(ids.length) && targets.length === ids.length}
              onCheckedChange={(checked) => setSelected(checked ? ids : [])}
            />
            <span>{t("allVisible")}</span>
          </label>
        </div>
      </div>

      {targets.length > 0 ? (
        <div
          data-testid="plan-roles-batch-bar"
          className="space-y-2.5 rounded-lg border border-brand/30 bg-brand/8 px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5">
              <Layers2 className="size-4 shrink-0 text-brand" aria-hidden="true" />
              <SettingsStatusBadge tone="brand">
                {t("batch")} · {targets.length}
              </SettingsStatusBadge>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="plan-role-batch-clear-selection"
                aria-label={t("clearSelection")}
                title={t("clearSelection")}
                onClick={() => setSelected([])}
                className="text-foreground-subtle hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <RuleStrategyControl
                label={t("batch")}
                rule={batch}
                choices={choices}
                update={setBatch}
                testIdPrefix="plan-role-batch"
              />
              <Button
                type="button"
                size="sm"
                disabled={
                  batch?.mode === "fixed" &&
                  (!validChoice(choices, batch.selection) ||
                    (!!batch.fallback && !validChoice(choices, batch.fallback)))
                }
                onClick={() => {
                  apply(targets, batch);
                  setSelected([]);
                }}
              >
                {t("apply")}
              </Button>
            </div>
          </div>
          <RuleLinkedDetails
            rule={batch}
            choices={choices}
            update={setBatch}
            testIdPrefix="plan-role-batch"
          />
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border/80 bg-card divide-y divide-border/70">
        {ids.map((id) => {
          const agent = catalog.get(id);
          const name = resolvePlanAgentDisplayName(agent, id, locale);
          const rule = rules[id];
          const hasCustomRule = Boolean(rule);
          const inheritsRule = planRuleIds(id)
            .slice(1)
            .some((key) => rules[key]);
          return (
            <div key={id} data-testid={"plan-role-" + id} className="space-y-2.5 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                  <Checkbox
                    checked={selected.includes(id)}
                    onCheckedChange={(checked) =>
                      setSelected(
                        checked ? [...selected, id] : selected.filter((item) => item !== id),
                      )
                    }
                  />
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      agent?.color ? SUBAGENT_COLOR_CLASS[agent.color] : "bg-foreground-subtlest",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate text-ui-base font-medium text-foreground">
                        {name}
                      </span>
                      {hasCustomRule ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-brand"
                        />
                      ) : null}
                      {!agent?.enabled ? (
                        <SettingsStatusBadge tone="neutral">
                          {intl
                            .formatMessage({ id: "settings.teams.inactive" })
                            .replace(/^[（(]|[）)]$/gu, "")}
                        </SettingsStatusBadge>
                      ) : null}
                    </span>
                  </span>
                </label>
                <div className="min-w-0 shrink-0">
                  <RuleStrategyControl
                    inheritsRule={inheritsRule}
                    label={name}
                    rule={rule}
                    choices={choices}
                    update={(nextRule) => apply([id], nextRule)}
                    testIdPrefix={"plan-role-" + id}
                  />
                </div>
              </div>
              {rule?.mode === "fixed" || rule?.mode === "parent" ? (
                <div className="sm:pl-6">
                  <RuleLinkedDetails
                    rule={rule}
                    choices={choices}
                    update={(nextRule) => apply([id], nextRule)}
                    testIdPrefix={"plan-role-" + id}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
