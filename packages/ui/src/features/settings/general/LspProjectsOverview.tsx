import { useState } from "react";
import { ChevronRight, Folder } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import type { LocalLspProjectGroup } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { cn } from "@/shared/lib/utils.js";

function normalizeFolderKey(path: string): string {
  return path.trim().replaceAll("\\", "/").toLowerCase();
}

export type LspRuntimeKey = "running" | "unknown" | "disabled" | "standby" | "notRunning";

/** 与侧栏一致：只有明确收到 false 才能给出待命/未启动的确定结论。 */
export function resolveLspRuntimeKey(status?: {
  running?: boolean;
  enabled?: boolean;
  trusted?: boolean;
}): LspRuntimeKey {
  if (status?.running === true) return "running";
  if (status?.running !== false) return "unknown";
  if (status.enabled === false) return "disabled";
  return status.enabled && status.trusted ? "standby" : "notRunning";
}

export function LspProjectsOverview({
  projectGroups,
  primaryWorkspacePath,
  settings,
}: {
  projectGroups: readonly LocalLspProjectGroup[];
  primaryWorkspacePath: string;
  settings: ReturnType<typeof useLspSettings>;
}) {
  const { intl } = useLCodeIntl();
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  if (projectGroups.length <= 1) return null;

  const message = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.lsp.${key}` }, values);
  const allExpanded = projectGroups.every((group) => expandedIds.has(group.id));
  const toggleExpanded = (projectId: string) => {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const resolveMemberStatus = (workspacePath: string) => {
    const live = settings.livePhase === "ready" ? settings.statuses.get(workspacePath) : undefined;
    if (workspacePath === primaryWorkspacePath && settings.snapshot) {
      // 读取失败或尚未结算时保留快照中已知的授权事实，但绝不把缺失的 running 解释成 false。
      return {
        root: settings.snapshot.root,
        enabled: settings.snapshot.enabled,
        trusted: settings.snapshot.trusted,
        running: live?.running,
        activeServers: live?.activeServers,
      };
    }
    return live;
  };

  // 统计跨多个本机项目重复引用的共享目录（如 zcode-full 同时属于 Lcode 与「插件」）。
  const folderProjectCounts = new Map<string, number>();
  for (const group of projectGroups) {
    const seenInProject = new Set<string>();
    for (const member of group.members) {
      if (member.remote) continue;
      const status = resolveMemberStatus(member.workspacePath);
      const key = normalizeFolderKey(status?.root ?? member.workspacePath);
      if (seenInProject.has(key)) continue;
      seenInProject.add(key);
      folderProjectCounts.set(key, (folderProjectCounts.get(key) ?? 0) + 1);
    }
  }

  return (
    <SettingsRow
      label={message("allLocalProjects")}
      description={message("allLocalProjectsScope")}
      control={
        <Button
          size="sm"
          variant="outline"
          data-testid="lsp-projects-toggle-all"
          onClick={() =>
            setExpandedIds(
              allExpanded ? new Set() : new Set(projectGroups.map((group) => group.id)),
            )
          }
        >
          {message(allExpanded ? "collapseAllProjects" : "expandAllProjects")}
        </Button>
      }
      detail={
        <div data-testid="lsp-projects-overview" className="min-w-0 w-full space-y-2">
          {projectGroups.map((group) => {
            const expanded = expandedIds.has(group.id);
            const localMembers = group.members.filter((m) => !m.remote);
            const resolvedRows = group.members.map((member) => ({
              member,
              status: member.remote ? undefined : resolveMemberStatus(member.workspacePath),
            }));
            const toggleTargets = resolvedRows.flatMap(({ member, status }) =>
              !member.remote && status?.root && status.trusted !== undefined
                ? [
                    {
                      workspacePath: member.workspacePath,
                      root: status.root,
                      trusted: status.trusted,
                    },
                  ]
                : [],
            );
            const activeCount = resolvedRows.filter(
              ({ member, status }) =>
                !member.remote && status?.enabled === true && status.trusted === true,
            ).length;
            const running = resolvedRows.some(({ status }) => status?.running === true);
            const unknownRuntime = resolvedRows.some(
              ({ member, status }) => !member.remote && status?.running === undefined,
            );
            const allActive = localMembers.length > 0 && activeCount === localMembers.length;
            const partial = activeCount > 0 && !allActive;
            // 开启比例包含未知目录，按钮方向只取可写目录。总开关关闭时保留授权，仍应提供开启操作。
            const canToggle = toggleTargets.length > 0;
            const disableAll =
              canToggle && settings.snapshot?.enabled && toggleTargets.every((t) => t.trusted);
            const hintId =
              localMembers.length > toggleTargets.length
                ? `lsp-project-batch-hint-${group.id}`
                : undefined;
            const tone: StatusDotTone = running
              ? "green"
              : unknownRuntime
                ? "muted"
                : allActive
                  ? "green"
                  : partial
                    ? "amber"
                    : "muted";

            return (
              <div
                key={group.id}
                data-testid={`lsp-project-card-${group.id}`}
                className="min-w-0 rounded-lg border border-border/80 bg-surface/40"
              >
                <div
                  className={cn(
                    "flex min-w-0 flex-col items-stretch justify-between gap-2 px-3 py-2 sm:flex-row sm:items-center",
                    expanded && "border-b border-border/60",
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    data-testid={`lsp-project-toggle-${group.id}`}
                    onClick={() => toggleExpanded(group.id)}
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0 text-foreground-subtle transition-transform duration-150",
                        expanded && "rotate-90",
                      )}
                    />
                    <Folder aria-hidden className="size-4 shrink-0 text-foreground-subtle" />
                    <bdi className="font-medium text-foreground">{group.name}</bdi>
                    {group.isCurrent ? (
                      <span className="rounded-sm border border-border/70 bg-selected px-1.5 py-0.5 text-ui-xs font-medium text-brand">
                        {message("currentProjectBadge")}
                      </span>
                    ) : null}
                    <span className="inline-flex items-center gap-1.5 text-ui-xs text-foreground-subtle">
                      <StatusDot tone={tone} />
                      <span>
                        {partial
                          ? message("partialAuthorized", {
                              active: activeCount,
                              total: localMembers.length,
                            })
                          : message("enabledCount", {
                              active: activeCount,
                              total: localMembers.length,
                            })}
                        {running
                          ? ` · ${message("running")}`
                          : unknownRuntime
                            ? ` · ${message("unknown")}`
                            : ""}
                      </span>
                    </span>
                  </button>
                  {localMembers.length > 0 ? (
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        data-testid={`lsp-project-batch-${group.id}`}
                        disabled={settings.pending || !canToggle}
                        aria-describedby={hintId}
                        onClick={() =>
                          settings.setGroupTrusted(toggleTargets, !disableAll, {
                            enableGlobalIfOff: true,
                          })
                        }
                      >
                        {message(disableAll ? "disableAll" : "enableAll")}
                      </Button>
                      {hintId ? (
                        <span id={hintId} className="text-ui-xs text-foreground-subtle">
                          {message(canToggle ? "skipUnknownFolders" : "noToggleableFolders")}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {expanded ? (
                  <div className="divide-y divide-border/60 px-3">
                    {resolvedRows.map(({ member, status }) => {
                      const memberLabel = member.label || getPathLeaf(member.workspacePath);
                      const canonicalPath = status?.root ?? member.workspacePath;
                      const isShared =
                        !member.remote &&
                        (folderProjectCounts.get(normalizeFolderKey(canonicalPath)) ?? 0) > 1;
                      const checked = Boolean(status?.enabled === true && status.trusted === true);
                      const runtimeKey = resolveLspRuntimeKey(status);
                      return (
                        <div
                          key={member.id}
                          className="flex min-w-0 items-center justify-between gap-3 py-2"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <bdi className="font-medium text-ui-sm text-foreground">
                                {memberLabel}
                              </bdi>
                              {isShared ? (
                                <span className="rounded-sm bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                                  {message("sharedFolderBadge")}
                                </span>
                              ) : null}
                              <span className="text-ui-xs text-foreground-subtle">
                                {member.remote
                                  ? message("remoteMember")
                                  : `${message(
                                      status?.trusted === undefined
                                        ? "unknownTrust"
                                        : status.trusted
                                          ? "authorized"
                                          : "untrusted",
                                    )} · ${message(runtimeKey)}`}
                                {status?.running && status.activeServers?.length
                                  ? ` (${status.activeServers.join(", ")})`
                                  : ""}
                              </span>
                            </div>
                            <bdi className="block break-all font-mono text-ui-xs text-foreground-subtle">
                              {canonicalPath}
                            </bdi>
                          </div>
                          {!member.remote && status?.root && status.trusted !== undefined ? (
                            <Switch
                              size="sm"
                              data-testid={`lsp-project-member-${group.id}-${member.id}`}
                              aria-label={`${group.name} · ${memberLabel}`}
                              checked={checked}
                              disabled={settings.pending}
                              onCheckedChange={(nextChecked) =>
                                settings.setGroupTrusted(
                                  [
                                    {
                                      workspacePath: member.workspacePath,
                                      root: status.root!,
                                      trusted: status.trusted!,
                                    },
                                  ],
                                  nextChecked,
                                  { enableGlobalIfOff: true },
                                )
                              }
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      }
    />
  );
}
