import { CodeXml, Settings2 } from "lucide-react";
import type { LspWorkspaceStatus } from "@lcode/shared";
import { Switch } from "@/components/ui/switch.js";
import { TooltipContent } from "@/components/ui/tooltip.js";
import type { lspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";

export type SidebarLspMemberRow = {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus | undefined;
};

export type ToggleableMemberRow = {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus & { root: string; trusted: boolean };
};

export function isToggleableMemberRow(row: SidebarLspMemberRow): row is ToggleableMemberRow {
  return Boolean(!row.member.remote && row.status?.root && row.status.trusted !== undefined);
}

function runtimeLabel(status?: LspWorkspaceStatus) {
  if (status?.running === true) return "settings.lsp.running";
  if (status?.running !== false) return "settings.lsp.unknown";
  if (status.enabled === false) return "settings.lsp.disabled";
  return status.enabled && status.trusted ? "settings.lsp.standby" : "settings.lsp.notRunning";
}

export function SidebarLspHoverCard({
  title,
  rows,
  localCount,
  activeAuthorizedCount,
  hasLocalMember,
  canToggle,
  canWriteSettings,
  currentlyAuthorized,
  toggling,
  onToggleAll,
  onToggleSingleMember,
  onOpenSettings,
}: {
  title: string;
  rows: readonly SidebarLspMemberRow[];
  localCount: number;
  activeAuthorizedCount: number;
  hasLocalMember: boolean;
  canToggle: boolean;
  canWriteSettings: boolean;
  currentlyAuthorized: boolean;
  toggling: boolean;
  onToggleAll: () => void;
  onToggleSingleMember: (
    workspacePath: string,
    status: LspWorkspaceStatus & { root: string; trusted: boolean },
    nextEnabled: boolean,
  ) => void;
  onOpenSettings: () => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <TooltipContent
      side="right"
      align="start"
      sideOffset={6}
      collisionPadding={8}
      className="max-h-[var(--radix-tooltip-content-available-height)] max-w-[min(23rem,var(--radix-tooltip-content-available-width))] flex-col items-start gap-2 overflow-y-auto p-2.5 text-left"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <CodeXml aria-hidden className="size-3.5 shrink-0 text-brand" />
          <span className="font-medium">{title}</span>
          {localCount > 1 ? (
            <span className="rounded-sm bg-tooltip-tag px-1.5 py-0.5 text-ui-xs tabular-nums text-tooltip-tag-foreground">
              {intl.formatMessage(
                { id: "settings.lsp.enabledCount" },
                { active: activeAuthorizedCount, total: localCount },
              )}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {localCount > 1 && canToggle ? (
            <button
              type="button"
              data-testid="sidebar-lsp-toggle-all"
              disabled={toggling}
              className="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-tooltip-tag px-2 py-0.5 text-ui-xs font-medium text-tooltip-foreground hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-50"
              onClick={(event) => {
                event.stopPropagation();
                onToggleAll();
              }}
            >
              {intl.formatMessage({
                id: currentlyAuthorized ? "settings.lsp.disableAll" : "settings.lsp.enableAll",
              })}
            </button>
          ) : null}
          {hasLocalMember ? (
            <button
              type="button"
              data-testid="sidebar-lsp-open-settings"
              aria-label={intl.formatMessage({ id: "settings.lsp.openSettingsAria" })}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-tooltip-tag px-2 py-0.5 text-ui-xs font-medium text-tooltip-foreground hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSettings();
              }}
            >
              <Settings2 aria-hidden className="size-3" />
              <span>{intl.formatMessage({ id: "settings.lsp.openSettings" })}</span>
            </button>
          ) : null}
        </div>
      </div>
      {rows.map((row) => {
        const { member, status } = row;
        const memberLabel = member.label || getPathLeaf(member.workspacePath);
        return (
          <div key={member.id} className="flex w-full min-w-0 items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="font-medium">{memberLabel}</span>
                {member.remote ? (
                  <span className="text-ui-xs text-tooltip-tag-foreground">
                    {intl.formatMessage({ id: "settings.lsp.remoteMember" })}
                  </span>
                ) : (
                  <span className="text-ui-xs text-tooltip-tag-foreground">
                    {intl.formatMessage({
                      id:
                        status?.trusted === undefined
                          ? "settings.lsp.unknownTrust"
                          : status.trusted
                            ? "settings.lsp.authorized"
                            : "settings.lsp.untrusted",
                    })}
                    {" · "}
                    {intl.formatMessage({ id: runtimeLabel(status) })}
                    {status?.running && status.activeServers?.length ? (
                      <span className="font-mono">{` (${status.activeServers.join(", ")})`}</span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="font-mono text-ui-xs text-tooltip-tag-foreground">
                {status?.root ?? member.workspacePath}
              </div>
            </div>
            {canWriteSettings && isToggleableMemberRow(row) ? (
              <Switch
                size="sm"
                data-testid={`sidebar-lsp-member-switch-${member.id}`}
                aria-label={`${memberLabel} · ${title}`}
                checked={Boolean(row.status.enabled && row.status.trusted)}
                disabled={toggling}
                onCheckedChange={(value) =>
                  onToggleSingleMember(member.workspacePath, row.status, value)
                }
              />
            ) : null}
          </div>
        );
      })}
      {canToggle ? (
        <div className="w-full border-t border-border/60 pt-1.5 text-ui-xs text-tooltip-tag-foreground">
          {intl.formatMessage({
            id: currentlyAuthorized
              ? "settings.lsp.quickToggleDisableHint"
              : "settings.lsp.quickToggleEnableHint",
          })}
        </div>
      ) : null}
    </TooltipContent>
  );
}
