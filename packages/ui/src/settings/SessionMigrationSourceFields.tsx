import { useId } from "react";
import { SESSION_IMPORT_PROVIDERS, type LCodeImportSessionSourceProvider } from "@lcode/shared";
import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import type { useSessionMigration } from "@/hooks/useSessionMigration.js";

export function SessionMigrationSourceFields({
  migration,
}: {
  migration: ReturnType<typeof useSessionMigration>;
}) {
  const { intl } = useLCodeIntl();
  const id = useId();
  const disabled = !migration.supportState.supported || migration.isBusy;
  return (
    <div className="w-full min-w-0 space-y-3">
      <div className="space-y-2">
        <label htmlFor={`${id}-source`} className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.migration.source" })}
        </label>
        <Select
          value={migration.provider}
          disabled={disabled}
          onValueChange={(value) =>
            migration.setProvider(value as LCodeImportSessionSourceProvider)
          }
        >
          <SelectTrigger
            id={`${id}-source`}
            data-testid="session-migration-source"
            className="w-full justify-between"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SESSION_IMPORT_PROVIDERS.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {provider === "claude" ? "Claude Code" : provider === "codex" ? "Codex" : "ChatGPT"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {migration.provider === "chatgpt" ? (
        <>
          <p className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.migration.chatgptHint" })}
          </p>
          <div className="space-y-2">
            <label htmlFor={`${id}-json`} className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.migration.exportFile" })}
            </label>
            <Input
              key={migration.provider}
              id={`${id}-json`}
              data-testid="session-migration-json"
              type="file"
              accept=".json,application/json"
              disabled={disabled}
              onChange={(event) => {
                void migration.loadExportFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {migration.exportFileName ? (
              <p className="break-all text-ui-caption text-foreground-subtle">
                {migration.exportFileName}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-target`} className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.migration.targetWorkspace" })}
            </label>
            <div className="flex min-w-0 gap-2">
              <Input
                id={`${id}-target`}
                data-testid="session-migration-target"
                value={migration.targetWorkspacePath}
                disabled={disabled}
                onChange={(event) => migration.setTargetWorkspacePath(event.target.value)}
              />
              {migration.chooseTargetWorkspace ? (
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    void migration.chooseTargetWorkspace?.();
                  }}
                >
                  {intl.formatMessage({ id: "settings.migration.chooseDirectory" })}
                </Button>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
