import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import type { IMcpSyncService } from "@lcode/services";
import type { LCodeMcpServer, McpIdleGovernanceEntry } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function McpIdleBanner({
  servers,
  mcpSyncService,
  onDisableServer,
}: {
  servers: readonly LCodeMcpServer[];
  mcpSyncService?: Partial<Pick<IMcpSyncService, "getIdleGovernance">>;
  onDisableServer: (id: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [idleEntries, setIdleEntries] = useState<McpIdleGovernanceEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const serverKey = servers.map((s) => `${s.id}:${s.name}:${s.enabled ? 1 : 0}`).join("|");

  useEffect(() => {
    let active = true;
    const fn = mcpSyncService?.getIdleGovernance;
    if (!fn || servers.length === 0) {
      setIdleEntries([]);
      return;
    }
    void fn({
      servers: servers.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled })),
    })
      .then((entries) => {
        if (active) setIdleEntries(entries);
      })
      .catch(() => {
        if (active) setIdleEntries([]);
      });
    return () => {
      active = false;
    };
  }, [mcpSyncService, serverKey]);

  if (idleEntries.length === 0) return null;

  const handleDisableAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      for (const entry of idleEntries) {
        await onDisableServer(entry.id);
      }
      setIdleEntries([]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="mcp-idle-governance-banner"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning/5 px-3.5 py-2.5 text-ui-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Clock className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span className="text-foreground">
          {intl.formatMessage({ id: "settings.mcp.idle.banner" }, { count: idleEntries.length })}
        </span>
        <div className="flex flex-wrap gap-1">
          {idleEntries.slice(0, 4).map((entry) => (
            <SettingsStatusBadge key={entry.id} tone="neutral" shape="pill">
              {entry.name} ·{" "}
              {intl.formatMessage({ id: "settings.mcp.idle.days" }, { days: entry.idleDays })}
            </SettingsStatusBadge>
          ))}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="mcp-idle-disable-all"
        disabled={busy}
        onClick={() => void handleDisableAll()}
      >
        {intl.formatMessage({
          id: busy ? "settings.mcp.idle.disabling" : "settings.mcp.idle.disableAll",
        })}
      </Button>
    </div>
  );
}
