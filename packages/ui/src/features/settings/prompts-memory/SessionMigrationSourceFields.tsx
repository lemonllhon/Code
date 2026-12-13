import { useId } from "react";
import { SESSION_IMPORT_PROVIDERS, type LCodeImportSessionSourceProvider } from "@lcode/shared";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { useSessionMigration } from "@/features/settings/prompts-memory/hooks/useSessionMigration.js";
import { Label } from "@/components/ui/label.js";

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
        <Label htmlFor={`${id}-source`} className="text-ui-sm font-medium text-foreground">
          {intl.formatMessage({ id: "settings.migration.source" })}
        </Label>
        <Select
          value={migration.provider}
          disabled={disabled}
          onValueChange={(value) =>
            migration.setProvider(value as LCodeImportSessionSourceProvider)
          }
        >
          <SelectTrigger
            id={`${id}-source`}
            size="lg"
            data-testid="session-migration-source"
            className="w-full justify-between"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SESSION_IMPORT_PROVIDERS.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {provider === "claude" ? "Claude Code" : "Codex"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {migration.provider === "codex" ? (
        <Label className="flex items-center gap-2 text-ui-sm font-normal text-foreground">
          <Checkbox
            checked={migration.includeArchived}
            disabled={disabled}
            onCheckedChange={(checked) => migration.setIncludeArchived(checked === true)}
          />
          {intl.formatMessage({ id: "settings.migration.includeArchived" })}
        </Label>
      ) : null}
    </div>
  );
}
