import { useMemo } from "react";
import {
  TID_MCP_OPEN_AUTHORIZATION_BUTTON,
  TID_MCP_SERVER_ROW,
  scanMcpServerConfig,
  testId,
  type McpServerStatus,
  type LCodeMcpServer,
} from "@lcode/shared";
import type { IMcpSyncService } from "@lcode/services";
import { McpIdleBanner } from "./McpIdleBanner.js";
import { ExtensionSecurityBadge } from "./ExtensionSecurityReport.js";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { settingsResourceRowInteraction } from "@/features/settings/shell/settingsResourceRowInteraction.js";
import { SettingsScopeBadge } from "@/features/settings/shell/SettingsScopeBadge.js";
import { McpFailurePresentation, resolveMcpFailureMessageId } from "./McpFailurePresentation.js";
import { SettingsResourceList } from "@/features/settings/shell/SettingsResourceGroup.js";
import {
  SettingsEmptyState,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";
import { McpServerGearButton } from "./McpServerGearButton.js";
import { runUserAction } from "@/shared/lib/userActionTelemetry.js";
import { Cable, ExternalLink, Plus } from "lucide-react";

export function McpStatusDot({
  status,
  attention = false,
  disabled = false,
  reason,
}: {
  status?: McpServerStatus;
  attention?: boolean;
  disabled?: boolean;
  reason: string;
}) {
  const tone: StatusDotTone = disabled
    ? "muted"
    : status === "connected"
      ? "green"
      : status === "connecting"
        ? "amber"
        : status === "error"
          ? "red"
          : attention
            ? "amber"
            : "muted";

  return (
    <ControlHintTooltip title={reason} className="max-w-64">
      <span className="inline-flex cursor-help items-center">
        <StatusDot tone={tone} spinning={!disabled && status === "connecting"} />
      </span>
    </ControlHintTooltip>
  );
}

function ScopeBadge({ scope }: { scope?: string }) {
  const normalizedScope = scope === "workspace" ? "workspace" : "user";
  return <SettingsScopeBadge scope={normalizedScope} includeMcpTestAttribute />;
}

function McpServerItem({
  server,
  onEdit,
  onToggle,
  onOpenAuthorization,
  hideMetadata,
}: {
  server: LCodeMcpServer;
  onEdit: (server: LCodeMcpServer) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onOpenAuthorization?: (server: LCodeMcpServer) => void;
  hideMetadata: boolean;
}) {
  const { intl } = useLCodeIntl();
  const typeLabel = server.config.command
    ? "stdio"
    : (server.config.type ?? (server.config.url ? "http" : "?"));
  const canEdit = !server.location || server.location.source === "zcode";
  const canOpenAuthorization = Boolean(server.authorization?.authorizationUrl);
  const openAuthorizationLabel = intl.formatMessage({
    id: "settings.mcp.oauth.openAuthorization",
  });
  const statusReason = intl.formatMessage({
    id:
      server.status === "error"
        ? resolveMcpFailureMessageId(server.failureKind)
        : server.status === "connected"
          ? "settings.mcp.status.connectedReason"
          : server.status === "connecting"
            ? "settings.mcp.status.connectingReason"
            : server.status === "disconnected"
              ? "settings.mcp.status.disconnectedReason"
              : "settings.mcp.status.unknownReason",
  });

  const mcpSecurityReport = useMemo(
    () =>
      scanMcpServerConfig({
        command: server.config.command,
        args: server.config.args,
        env: server.config.env,
        url: server.config.url,
        headers: server.config.headers ?? server.config.http_headers,
      }),
    [
      server.config.args,
      server.config.command,
      server.config.env,
      server.config.headers,
      server.config.http_headers,
      server.config.url,
    ],
  );

  const description = server.config.url
    ? `${typeLabel} · ${server.config.url}`
    : server.config.command
      ? `${typeLabel} · ${server.config.command} ${(server.config.args ?? []).join(" ")}`
      : typeLabel;

  return (
    <div
      className={`grid cursor-default grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors ${canEdit ? "hover:bg-hover" : ""}`}
      {...settingsResourceRowInteraction(canEdit ? () => onEdit(server) : undefined)}
      data-mcp-status={server.status ?? ""}
      data-mcp-tool-count={server.toolCount}
      data-testid={testId(TID_MCP_SERVER_ROW, server.name)}
    >
      <div
        className="relative flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface text-foreground-subtle"
        data-mcp-status-dot-placement="icon-corner"
      >
        <Cable className="size-4" aria-hidden="true" />
        <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-card-border bg-card">
          <McpStatusDot status={server.status} reason={statusReason} />
        </span>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-ui-base font-medium text-foreground">{server.name}</span>
          {!hideMetadata ? <ScopeBadge scope={server.scope} /> : null}
          <ExtensionSecurityBadge report={mcpSecurityReport} />
          {!hideMetadata && typeof server.toolCount === "number" && (
            <SettingsStatusBadge tone="neutral">
              {intl.formatMessage(
                { id: "settings.mcp.status.toolCount" },
                { count: String(server.toolCount) },
              )}
            </SettingsStatusBadge>
          )}
        </div>
        <div className="mt-1 truncate text-ui-sm text-foreground-subtle">{description}</div>
        {!hideMetadata && server.status === "connected" ? (
          <>
            {server.toolNames?.length ? (
              <p className="mt-1 break-words text-ui-sm text-foreground-subtle">
                {server.toolNames.join(", ")}
              </p>
            ) : null}
            {server.connectDurationMs !== undefined && server.listToolsDurationMs !== undefined ? (
              <p className="mt-1 text-ui-sm text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.mcp.status.stageTiming" },
                  {
                    connect: server.connectDurationMs,
                    discover: server.listToolsDurationMs,
                  },
                )}
              </p>
            ) : null}
          </>
        ) : null}
        {server.status === "error" ? (
          <McpFailurePresentation error={server.error} failureKind={server.failureKind} />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canOpenAuthorization && (
          <TooltipButton
            variant="link"
            size="sm"
            className="text-brand hover:text-brand/80"
            aria-label={openAuthorizationLabel}
            data-testid={testId(TID_MCP_OPEN_AUTHORIZATION_BUTTON, server.name)}
            hint={openAuthorizationLabel}
            onClick={() =>
              runUserAction({
                input: { featureId: "extension.mcp", action: "authorize", trigger: "button" },
                operation: () => onOpenAuthorization?.(server),
                completed: { resultSource: "platform_result" },
                failureStage: "mcp_authorize",
              })
            }
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            <span className="hidden sm:inline">{openAuthorizationLabel}</span>
          </TooltipButton>
        )}
        {canEdit ? <McpServerGearButton name={server.name} onClick={() => onEdit(server)} /> : null}
        <Switch checked={server.enabled} onCheckedChange={(v) => onToggle(server.id, v)} />
      </div>
    </div>
  );
}

export function McpServerList({
  servers,
  mcpSyncService,
  onCreate,
  onEdit,
  onToggle,
  onOpenAuthorization,
  emptyTitle,
  emptyDescription,
  hideMetadata = false,
}: {
  servers: LCodeMcpServer[];
  mcpSyncService?: Partial<Pick<IMcpSyncService, "getIdleGovernance">>;
  onCreate: () => void;
  onEdit: (server: LCodeMcpServer) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onOpenAuthorization?: (server: LCodeMcpServer) => void;
  emptyTitle: string;
  emptyDescription: string;
  hideMetadata?: boolean;
}) {
  const { intl } = useLCodeIntl();

  if (servers.length === 0) {
    return (
      <SettingsEmptyState
        icon={<Cable />}
        title={emptyTitle}
        description={emptyDescription}
        action={
          <Button variant="outline" size="sm" onClick={onCreate}>
            <Plus className="size-4" />
            <span>{intl.formatMessage({ id: "settings.mcp.create.open" })}</span>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      {mcpSyncService ? (
        <McpIdleBanner
          servers={servers}
          mcpSyncService={mcpSyncService}
          onDisableServer={async (id) => {
            onToggle(id, false);
          }}
        />
      ) : null}
      <SettingsResourceList
        items={servers}
        getKey={(server) => server.id}
        renderItem={(server) => (
          <McpServerItem
            server={server}
            onEdit={onEdit}
            onToggle={onToggle}
            onOpenAuthorization={onOpenAuthorization}
            hideMetadata={hideMetadata}
          />
        )}
      />
    </div>
  );
}
