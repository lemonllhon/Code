import type { LCodePluginDiagnostic, LCodePluginInfo } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import {
  PluginDetailRow,
  PluginHookDetails,
  PluginWarningList,
} from "@/settings/InstalledPluginManagement.js";
import { PluginStoreAdvancedSection } from "@/settings/PluginStoreDetailView.js";
import type { StorePluginItem } from "@/settings/pluginStoreListing.js";

export interface PluginStoreDetailAdvancedProps {
  detailItem: StorePluginItem;
  info: LCodePluginInfo;
  updatePending: boolean;
  warnings: LCodePluginDiagnostic[];
  operationId: string | null;
  onUpdatePlugin: (pluginId: string) => void;
}

export function PluginStoreDetailAdvanced({
  detailItem,
  info,
  updatePending,
  warnings,
  operationId,
  onUpdatePlugin,
}: PluginStoreDetailAdvancedProps) {
  const { intl } = useLCodeIntl();

  return (
    <div className="space-y-4">
      {updatePending ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <div className="min-w-0">
            <p className="text-ui-base font-medium text-foreground">
              {detailItem.installedMeta?.updateStatus === "update-available"
                ? intl.formatMessage(
                    { id: "settings.plugins.detail.updateAvailable" },
                    { version: detailItem.installedMeta?.latestVersion ?? "" },
                  )
                : intl.formatMessage({ id: "settings.plugins.detail.versionChanged" })}
            </p>
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({
                id: "settings.plugins.detail.updateNewSessionsNote",
              })}
            </p>
          </div>
          <Button
            type="button"
            data-testid="plugin-store-detail-update"
            variant="outline"
            size="sm"
            disabled={operationId === `plugin:update:${detailItem.id}`}
            onClick={() => onUpdatePlugin(detailItem.id)}
          >
            {intl.formatMessage({ id: "settings.plugins.detail.update" })}
          </Button>
        </div>
      ) : null}
      <PluginStoreAdvancedSection>
        {warnings.length > 0 ? (
          <div>
            <div className="mb-2 text-ui-xs font-medium text-foreground">
              {intl.formatMessage({ id: "settings.plugins.detail.warnings" })}
            </div>
            <PluginWarningList warnings={warnings} />
          </div>
        ) : null}
        <PluginDetailRow
          label={intl.formatMessage({ id: "settings.plugins.detail.rootPath" })}
          value={info.rootPath}
        />
        {(info.hookDetails ?? []).length > 0 ? (
          <PluginHookDetails hooks={info.hookDetails ?? []} />
        ) : null}
      </PluginStoreAdvancedSection>
    </div>
  );
}
