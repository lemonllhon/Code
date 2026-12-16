import { useState } from "react";
import type { AgentSummary, RoleTeam } from "@lcode/shared";
import { Checkbox } from "@/components/ui/checkbox.js";
import { SettingsSegmentedTabs } from "@/features/settings/shell/SettingsSegmentedTabs.js";
import {
  SettingsSurfaceCard,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  resolvePlanAgentDisplayName,
  resolvePlanTeamDisplayName,
} from "../model-plans/planModelHelpers.js";
import { RoleTeamManager, type TeamProps } from "./RoleTeamManager.js";

type Group = "teams" | "exclusive" | "individual";
export function RoleGroupTabs({
  value,
  onChange,
  project = false,
}: {
  value: Group;
  onChange: (value: Group) => void;
  project?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const prefix = project ? "project-groups" : "manage-groups";
  return (
    <SettingsSegmentedTabs<Group>
      value={value}
      onValueChange={onChange}
      ariaLabel={intl.formatMessage({ id: "settings.subagents.topTab.teams" })}
      items={[
        {
          value: "teams",
          label: intl.formatMessage({ id: "settings.teams.title" }),
          testId: prefix + "-teams",
        },
        {
          value: "exclusive",
          label: intl.formatMessage({ id: "settings.teams.exclusive" }),
          testId: prefix + "-exclusive",
        },
        ...(project
          ? [
              {
                value: "individual" as const,
                label: intl.formatMessage({ id: "settings.teams.individual" }),
                testId: prefix + "-individual",
              },
            ]
          : []),
      ]}
    />
  );
}

export function RoleGroupManager(
  props: Pick<TeamProps, "teams" | "agents" | "onChange" | "teamUsageCounts">,
) {
  const [group, setGroup] = useState<Group>("teams");
  return (
    <>
      <RoleGroupTabs value={group} onChange={setGroup} />
      <RoleTeamManager
        key={group}
        workspacePath=""
        selected={[]}
        exclusive={group === "exclusive"}
        {...props}
        onChange={async (action) => {
          await props.onChange(action);
          if (action.type === "save") setGroup(action.exclusive ? "exclusive" : "teams");
        }}
      />
    </>
  );
}

export function ProjectExclusiveRoles({
  teams,
  agents,
  selected,
  onChange,
}: {
  teams: RoleTeam[];
  agents: AgentSummary[];
  selected: string[];
  onChange: (roles: string[]) => Promise<void>;
}) {
  const { intl, locale } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: "settings.teams." + key });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const catalog = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent]));
  const groups = teams.filter((team) => team.exclusive);
  const grants = new Set(selected);
  async function toggle(names: string[], checked: boolean) {
    const next = new Set(selected);
    for (const name of names) {
      if (!checked) next.delete(name);
      else if (catalog.get(name)?.enabled) next.add(name);
    }
    setFailed(false);
    setBusy(true);
    try {
      await onChange([...next]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsSurfaceCard title={t("exclusive")} description={t("grantHint")}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {!groups.length && (
          <p className="text-ui-sm text-foreground-subtle">{t("emptyExclusive")}</p>
        )}
        {groups.map((team) => {
          const names = team.roles.map((name) => name.trim().toLowerCase());
          const eligible = names.filter((name) => catalog.get(name)?.enabled || grants.has(name));
          const count = eligible.filter((name) => grants.has(name)).length;
          return (
            <div key={team.id} className="min-w-0 space-y-3 rounded-lg border border-border p-3">
              <label className="flex items-center gap-2 text-ui-base font-medium">
                <Checkbox
                  data-testid={"exclusive-group-" + team.id}
                  disabled={!eligible.length}
                  checked={count === 0 ? false : count === eligible.length ? true : "indeterminate"}
                  onCheckedChange={(value) => void toggle(eligible, value === true)}
                />
                <span className="wrap-anywhere">{resolvePlanTeamDisplayName(team, intl)}</span>
              </label>
              <div className="flex flex-wrap gap-3">
                {names.map((name) => {
                  const agent = catalog.get(name);
                  return (
                    <label className="flex min-w-0 items-center gap-2 text-ui-sm" key={name}>
                      <Checkbox
                        data-testid={"exclusive-role-" + name}
                        checked={grants.has(name)}
                        disabled={!agent?.enabled && !grants.has(name)}
                        onCheckedChange={(value) => void toggle([name], value === true)}
                      />
                      <span className="wrap-anywhere">
                        {agent ? resolvePlanAgentDisplayName(agent, agent.id, locale) : name}
                        {!agent?.enabled ? t("inactive") : ""}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </fieldset>
      {failed && (
        <SettingsNotice tone="destructive" role="alert">
          {t("failed")}
        </SettingsNotice>
      )}
    </SettingsSurfaceCard>
  );
}
