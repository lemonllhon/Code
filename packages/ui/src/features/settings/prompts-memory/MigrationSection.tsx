import { useId, useMemo } from "react";
import { Filter, Loader2, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Label } from "@/components/ui/label.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  SettingsNotice,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useSessionMigration } from "@/features/settings/prompts-memory/hooks/useSessionMigration.js";
import { SessionMigrationSourceFields } from "./SessionMigrationSourceFields.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { MigrationCandidatesCard } from "./MigrationCandidatesCard.js";

const RANGE_OPTIONS = ["7d", "30d", "90d", "all"] as const;
const WORKSPACE_FILTER_OPTIONS = ["all", "current"] as const;

export function MigrationSection({
  workspacePath,
  workspaceIdentity,
  isDesktop,
}: {
  workspacePath: string | null;
  workspaceIdentity?: string;
  isDesktop?: boolean;
}) {
  const { intl, locale } = useLCodeIntl();
  const id = useId();
  const migration = useSessionMigration({ workspacePath, workspaceIdentity, isDesktop });
  const {
    supportState,
    workspaceFilterMode,
    setWorkspaceFilterMode,
    hasCurrentWorkspaceFilter,
    range,
    setRange,
    limitInput,
    setLimitInput,
    scanLimit,
    candidates,
    selectedSessionIds,
    selectedCount,
    scanError,
    importError,
    lastImportResult,
    isScanning,
    isImporting,
    scan,
    importSelectedSessions,
    toggleSessionSelection,
    selectAllSessions,
    clearSelectedSessions,
  } = migration;

  const dateTimeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [locale],
  );

  const unsupportedDescription =
    supportState.reason === "desktopOnly"
      ? intl.formatMessage({ id: "settings.migration.unsupported.desktopOnly" })
      : null;

  return (
    <div className="space-y-5">
      <SettingsSurfaceCard
        icon={<Filter />}
        title={intl.formatMessage({ id: "settings.migration.filtersTitle" })}
        description={intl.formatMessage({ id: "settings.migration.filtersDescription" })}
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!migration.canScan || migration.isBusy}
            onClick={() => {
              void scan();
            }}
          >
            {isScanning ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCcw className="size-3.5" />
            )}
            {intl.formatMessage({ id: "settings.migration.scan" })}
          </Button>
        }
        contentClassName="space-y-4"
      >
        {!supportState.supported ? (
          <SettingsNotice
            tone="warning"
            surface="inset"
            role="status"
            title={intl.formatMessage({ id: "settings.migration.unsupported.title" })}
          >
            {unsupportedDescription}
          </SettingsNotice>
        ) : null}

        <SessionMigrationSourceFields migration={migration} />
        <div className="grid gap-4 xl:grid-cols-3">
          <div className="space-y-2">
            <Label
              htmlFor={`${id}-workspace-filter`}
              className="text-ui-sm font-medium text-foreground"
            >
              {intl.formatMessage({ id: "settings.migration.workspaceFilterLabel" })}
            </Label>
            <Select
              value={workspaceFilterMode}
              disabled={!supportState.supported || isScanning || isImporting}
              onValueChange={(value) =>
                setWorkspaceFilterMode(value as (typeof WORKSPACE_FILTER_OPTIONS)[number])
              }
            >
              <SelectTrigger
                id={`${id}-workspace-filter`}
                size="lg"
                className="w-full justify-between"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {intl.formatMessage({ id: "settings.migration.workspaceFilter.all" })}
                </SelectItem>
                {hasCurrentWorkspaceFilter ? (
                  <SelectItem value="current">
                    {intl.formatMessage({ id: "settings.migration.workspaceFilter.current" })}
                  </SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${id}-range`} className="text-ui-sm font-medium text-foreground">
              {intl.formatMessage({ id: "settings.migration.rangeLabel" })}
            </Label>
            <Select
              value={range}
              disabled={!supportState.supported || isScanning || isImporting}
              onValueChange={(value) => setRange(value as (typeof RANGE_OPTIONS)[number])}
            >
              <SelectTrigger id={`${id}-range`} size="lg" className="w-full justify-between">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RANGE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {intl.formatMessage({ id: `settings.migration.range.${option}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${id}-limit`} className="text-ui-sm font-medium text-foreground">
              {intl.formatMessage({ id: "settings.migration.limitLabel" })}
            </Label>
            <NumberInput
              id={`${id}-limit`}
              min={1}
              max={500}
              className="h-8"
              value={limitInput}
              disabled={!supportState.supported || isScanning || isImporting}
              onChange={(event) => setLimitInput(event.target.value)}
            />
            <div className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.migration.limitHint" },
                { max: String(scanLimit) },
              )}
            </div>
          </div>
        </div>

        {scanError ? (
          <SettingsNotice
            tone="destructive"
            surface="inset"
            role="alert"
            title={intl.formatMessage({ id: "settings.migration.scanFailedTitle" })}
          >
            {intl.formatMessage(
              { id: "settings.migration.scanFailedDescription" },
              { error: scanError },
            )}
          </SettingsNotice>
        ) : null}
      </SettingsSurfaceCard>

      <MigrationCandidatesCard
        supportState={supportState}
        candidates={candidates}
        selectedSessionIds={selectedSessionIds}
        selectedCount={selectedCount}
        importError={importError}
        lastImportResult={lastImportResult}
        isImporting={isImporting}
        isScanning={isScanning}
        dateTimeFormatter={dateTimeFormatter}
        onToggleSelection={toggleSessionSelection}
        onSelectAll={selectAllSessions}
        onClearSelection={clearSelectedSessions}
        onImportSelected={() => {
          void importSelectedSessions();
        }}
      />
    </div>
  );
}
