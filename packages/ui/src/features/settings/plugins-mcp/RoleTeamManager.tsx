import { useEffect, useState } from "react";
import { Pencil, Plus, RotateCcw, Trash2, Users } from "lucide-react";
import type { AgentSummary, RoleTeam, RoleTeamMutation } from "@lcode/shared";
import {
  defaultRoleTeams,
  exclusiveRoleNames,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  resolvePlanAgentDisplayName,
  resolvePlanTeamDisplayName,
} from "../model-plans/planModelHelpers.js";
import { projectRoleSelection } from "./projectRoleSelection.js";
import { ProjectRoleMembers } from "./ProjectRoleMembers.js";
import { RoleTeamEditDialog, type RoleTeamDraft } from "./RoleTeamEditDialog.js";

export interface TeamProps {
  individual?: boolean;
  exclusive?: boolean;
  exclusiveRoles?: string[];
  teams: RoleTeam[];
  agents: readonly AgentSummary[];
  selected: string[];
  extraRoles?: string[];
  workspaceIdentity?: string;
  workspacePath: string;
  teamUsageCounts?: ReadonlyMap<string, number>;
  onChange: (params: RoleTeamMutation) => Promise<void>;
}

function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

const presets = defaultRoleTeams();

export function RoleTeamManager({
  teams: allTeams,
  individual = false,
  exclusive = false,
  exclusiveRoles = [],
  agents,
  selected,
  workspacePath,
  extraRoles = [],
  workspaceIdentity,
  teamUsageCounts,
  onChange,
}: TeamProps) {
  const { intl, locale } = useLCodeIntl();
  const t = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: "settings.teams." + key }, values);
  const [draft, setDraft] = useState<RoleTeamDraft>();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 组件就地切换项目时不卸载，切换后重置上次错误提示。
  useEffect(() => setError(""), [workspacePath]);
  const teams = allTeams.filter((team) => !!team.exclusive === exclusive);
  const restricted = exclusiveRoleNames(allTeams);
  const valid = selected.filter((id) => teams.some((team) => team.id === id));
  const available = new Map(
    agents
      .filter((agent) => !isCoreBuiltInSubagentName(agent.name))
      .map((agent) => [agent.name.toLowerCase(), agent]),
  );
  const members = [...new Set([...available.keys(), ...(draft?.roles ?? [])])];
  const effective = projectRoleSelection(
    agents,
    allTeams,
    selected,
    exclusiveRoles,
    extraRoles,
    workspaceIdentity?.trim() || workspacePath,
  );
  const specialists = effective.filter((agent) => !isCoreBuiltInSubagentName(agent.name));
  const extras = new Set(extraRoles.filter((name) => !restricted.has(name)));
  const hasGrants = exclusiveRoles.some((r) => restricted.has(r.trim().toLowerCase()));
  const projectBadge = individual
    ? extras.size
    : selected.length || extras.size || hasGrants
      ? valid.length
      : t("global");
  function label(name: string) {
    const agent = available.get(name);
    return agent?.source === "plugin"
      ? agent.name
      : resolvePlanAgentDisplayName(agent, name, locale);
  }
  const title = (team: RoleTeam) => resolvePlanTeamDisplayName(team, intl);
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

  const select = (teamIds: string[]) =>
    submit({ type: "select", workspacePath, workspaceIdentity, teamIds });

  if (workspacePath) {
    return (
      <SettingsSurfaceCard
        testId="role-teams"
        icon={<Users />}
        title={t(individual ? "individual" : "title")}
        description={t(individual ? "individualHint" : "hint")}
        badge={
          <SettingsStatusBadge tone={valid.length > 0 ? "brand" : "neutral"}>
            {projectBadge}
          </SettingsStatusBadge>
        }
        action={
          !individual && selected.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void select([])}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              <span>{t("reset")}</span>
            </Button>
          ) : undefined
        }
        contentClassName="space-y-3"
      >
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {!individual && (
            <>
              {valid.length !== selected.length ? (
                <SettingsNotice tone="warning" surface="inset" role="alert">
                  {t("missing")}
                </SettingsNotice>
              ) : null}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {teams.map((team) => {
                  const checked = valid.includes(team.id);
                  return (
                    <label
                      key={team.id}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                        checked
                          ? "border-brand/45 bg-selected text-foreground"
                          : "border-border/80 bg-surface/35 text-foreground hover:bg-hover",
                      )}
                    >
                      <Checkbox
                        className="mt-0.5"
                        data-testid={"select-team-" + team.id}
                        checked={checked}
                        onCheckedChange={() => void select(toggle(valid, team.id))}
                      />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="text-ui-base font-medium text-foreground">
                            {title(team)}
                          </span>
                          <SettingsStatusBadge tone="neutral">
                            {t("memberCount", { count: team.roles.length })}
                          </SettingsStatusBadge>
                        </span>
                        <span className="block break-words text-ui-xs leading-4 text-foreground-subtle">
                          {team.roles
                            .map(
                              (name) => label(name) + (restricted.has(name) ? t("restricted") : ""),
                            )
                            .join(" · ")}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
          <ProjectRoleMembers
            restricted={restricted}
            available={available}
            effective={specialists.map((agent) => agent.name.toLowerCase())}
            basic={effective.length - specialists.length}
            showExtras={individual}
            extras={extras}
            label={label}
            onToggle={(name) =>
              void submit({
                type: "individual",
                workspacePath,
                workspaceIdentity,
                expectedRoles: extraRoles,
                roles: toggle([...extras], name),
              })
            }
          />
          {error ? (
            <SettingsNotice tone="destructive" surface="inset" role="alert">
              {error}
            </SettingsNotice>
          ) : null}
        </fieldset>
      </SettingsSurfaceCard>
    );
  }

  return (
    <div className="space-y-4" data-testid="role-teams">
      <SettingsSurfaceCard
        icon={<Users />}
        title={t(exclusive ? "exclusive" : "title")}
        description={t(exclusive ? "isolationHint" : "manageDescription")}
        badge={<SettingsStatusBadge tone="neutral">{teams.length}</SettingsStatusBadge>}
        action={
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDeleting(undefined);
              setError("");
              setDraft({ name: "", roles: [], exclusive });
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>{t(exclusive ? "createExclusive" : "create")}</span>
          </Button>
        }
        contentClassName="space-y-3"
      >
        {teams.length === 0 ? (
          <SettingsEmptyState
            surface="inset"
            icon={<Users />}
            title={t(exclusive ? "noExclusive" : "emptyTitle")}
            description={t(exclusive ? "grantHint" : "emptyDescription")}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {teams.map((team) => {
              const usageCount = teamUsageCounts?.get(team.id) ?? 0;
              return (
                <div
                  key={team.id}
                  data-testid={`role-team-card-${team.id}`}
                  className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border/80 bg-surface/35 p-3.5"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate text-ui-base font-medium text-foreground">
                        {title(team)}
                      </span>
                      <SettingsStatusBadge tone="neutral">
                        {t("memberCount", { count: team.roles.length })}
                      </SettingsStatusBadge>
                      {usageCount > 0 ? (
                        <SettingsStatusBadge tone="brand">
                          {t("usedByProjects", { count: usageCount })}
                        </SettingsStatusBadge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {team.roles.map((roleName) => {
                        const normalized = roleName.toLowerCase();
                        const agent = available.get(normalized);
                        return (
                          <span
                            key={roleName}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-card px-2 py-0.5 text-ui-xs text-foreground"
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                agent?.color
                                  ? SUBAGENT_COLOR_CLASS[agent.color]
                                  : "bg-foreground-subtlest",
                              )}
                            />
                            <span>
                              {label(normalized)}
                              {!agent?.enabled ? t("inactive") : ""}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2.5">
                    {deleting === team.id ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={() => void submit({ type: "delete", id: team.id })}
                        >
                          {t("confirm")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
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
                          variant="outline"
                          disabled={busy || Boolean(draft)}
                          onClick={() => {
                            setDeleting(undefined);
                            setError("");
                            setDraft({ ...team, name: title(team) });
                          }}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>{t("edit")}</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy || Boolean(draft)}
                          onClick={() => setDeleting(team.id)}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          <span>{t("delete")}</span>
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {error && !draft ? (
          <SettingsNotice tone="destructive" surface="inset" role="alert">
            {error}
          </SettingsNotice>
        ) : null}
      </SettingsSurfaceCard>

      <RoleTeamEditDialog
        draft={draft}
        members={members}
        available={available}
        busy={busy}
        error={error}
        label={label}
        onExclusiveChange={(value) => draft && setDraft({ ...draft, exclusive: value })}
        onNameChange={(name) => draft && setDraft({ ...draft, name })}
        onToggleRole={(name) => draft && setDraft({ ...draft, roles: toggle(draft.roles, name) })}
        onSave={() => {
          if (!draft) return;
          void submit({
            type: "save",
            ...draft,
            name:
              presets.find((item) => item.id === draft.id && t(item.id) === draft.name)?.name ??
              draft.name,
          });
        }}
        onClose={() => {
          setDraft(undefined);
          setError("");
        }}
      />
    </div>
  );
}
