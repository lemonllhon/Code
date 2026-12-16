import { useState } from "react";
import type { AgentSummary, RoleTeam, RoleTeamMutation } from "@lcode/shared";
import {
  defaultRoleTeams,
  findSpecialistRolePreset,
  isCoreBuiltInSubagentName,
  resolveTeamRoles,
  teamAllowsRole,
} from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

interface TeamProps {
  teams: RoleTeam[];
  agents: readonly AgentSummary[];
  selected: string[];
  workspacePath: string;
  onChange: (params: RoleTeamMutation) => Promise<void>;
}

function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

const presets = defaultRoleTeams();

export function RoleTeamManager({ teams, agents, selected, workspacePath, onChange }: TeamProps) {
  const { intl, locale } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: "settings.teams." + key });
  const [draft, setDraft] = useState<{ id?: string; name: string; roles: string[] }>();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = selected.filter((id) => teams.some((team) => team.id === id));
  const available = new Map(
    agents
      .filter((agent) => !isCoreBuiltInSubagentName(agent.name))
      .map((agent) => [agent.name.toLowerCase(), agent]),
  );
  const members = [...new Set([...available.keys(), ...(draft?.roles ?? [])])];
  const roles = resolveTeamRoles(
    { roleTeams: teams, projectRoleTeams: { [workspacePath]: selected } },
    workspacePath,
  );
  const effective = [...available.keys()].filter(
    (name) => available.get(name)?.enabled && teamAllowsRole(roles, name),
  );
  function label(name: string) {
    const agent = available.get(name);
    const preset = agent?.source === "built-in" ? findSpecialistRolePreset(name) : undefined;
    return preset
      ? locale.startsWith("zh")
        ? preset.labelZh
        : preset.labelEn
      : (agent?.name ?? name);
  }
  function title(team: RoleTeam) {
    return presets.some((item) => item.id === team.id && item.name === team.name)
      ? t(team.id)
      : team.name;
  }
  async function submit(params: RoleTeamMutation) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onChange(params);
      setDraft(undefined);
      setDeleting(undefined);
    } catch {
      setError(t("failed"));
    } finally {
      setBusy(false);
    }
  }
  const select = (teamIds: string[]) => submit({ type: "select", workspacePath, teamIds });
  return (
    <details
      className="rounded-lg border border-border bg-surface text-ui-base"
      data-testid="role-teams"
      open={!!workspacePath}
    >
      <summary className="cursor-pointer px-3 py-2 font-medium">
        {t("title")} ·{" "}
        {workspacePath ? (selected.length ? valid.length : t("global")) : teams.length}
      </summary>
      <fieldset disabled={busy} className="min-w-0 space-y-3 px-3 pb-3">
        {workspacePath ? (
          <div className="space-y-2">
            <p className="text-ui-sm text-foreground-subtle">{t("hint")}</p>
            {valid.length !== selected.length && (
              <p role="alert" className="text-destructive">
                {t("missing")}
              </p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {teams.map((team) => (
                <label
                  key={team.id}
                  className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2"
                >
                  <Checkbox
                    data-testid={"select-team-" + team.id}
                    checked={valid.includes(team.id)}
                    onCheckedChange={() => void select(toggle(valid, team.id))}
                  />
                  <span className="min-w-0 break-words">
                    {title(team)}
                    <span className="block text-ui-sm text-foreground-subtle">
                      {team.roles.map(label).join(" · ")}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words" data-testid="effective-roles">
                {t("enabled")} ({effective.length}) · {effective.map(label).join(" · ")}
              </span>
              {selected.length > 0 && (
                <Button type="button" variant="ghost" size="sm" onClick={() => void select([])}>
                  {t("reset")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            {teams.map((team) => (
              <div key={team.id} className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-40 break-words">
                  {title(team)}
                  <p className="text-ui-sm text-foreground-subtle">
                    {team.roles.map(label).join(" · ")}
                  </p>
                </div>
                {deleting === team.id ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void submit({ type: "delete", id: team.id })}
                    >
                      {t("confirm")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleting(undefined)}
                    >
                      {t("cancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!!draft}
                      onClick={() => {
                        setDeleting(undefined);
                        setDraft({ ...team, name: title(team) });
                      }}
                    >
                      {t("edit")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!!draft}
                      onClick={() => setDeleting(team.id)}
                    >
                      {t("delete")}
                    </Button>
                  </>
                )}
              </div>
            ))}
            {draft ? (
              <div className="space-y-3 border-t border-border pt-3">
                <Input
                  aria-label={t("name")}
                  placeholder={t("name")}
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                <div className="grid max-h-64 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                  {members.map((name) => (
                    <label key={name} className="flex min-w-0 cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={draft.roles.includes(name)}
                        onCheckedChange={() =>
                          setDraft({ ...draft, roles: toggle(draft.roles, name) })
                        }
                      />
                      <span className="min-w-0 break-words">
                        {label(name)}
                        {!available.get(name)?.enabled && t("inactive")}
                      </span>
                    </label>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!draft.name.trim() || !draft.roles.length}
                    onClick={() =>
                      void submit({
                        type: "save",
                        ...draft,
                        name:
                          presets.find((item) => item.id === draft.id && t(item.id) === draft.name)
                            ?.name ?? draft.name,
                      })
                    }
                  >
                    {t("save")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setDraft(undefined)}
                  >
                    {t("cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setDeleting(undefined);
                  setDraft({ name: "", roles: [] });
                }}
              >
                {t("create")}
              </Button>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </fieldset>
    </details>
  );
}
