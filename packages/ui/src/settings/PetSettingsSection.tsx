import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PetMarketLauncher } from "@/pet-market/PetMarketDialog.js";
import { CodexPetImporter } from "@/pet-market/CodexPetImporter.js";
import { petDisplayModeSchema } from "@lcode/shared";
import { usePetDisplaySettings } from "@/hooks/usePetDisplaySettings.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsRow } from "./SettingsPageParts.js";

export function PetSettingsSection() {
  const { intl } = useLCodeIntl();
  const display = usePetDisplaySettings();
  const text = (key: string) => intl.formatMessage({ id: `petMarket.${key}` });
  if (display.remoteControl) return null;
  return (
    <section className="space-y-2 py-3" data-testid="pet-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-base font-medium">
          {intl.formatMessage({ id: "petMarket.settings" })}
        </h2>
        <div className="flex flex-wrap items-center gap-1">
          <CodexPetImporter />
          <PetMarketLauncher />
        </div>
      </div>
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "petMarket.description" })}
      </p>
      <SettingsRow
        label={text("displayMode")}
        control={
          <Select
            value={display.mode}
            disabled={display.busy}
            onValueChange={(value) => void display.save(value)}
          >
            <SelectTrigger data-testid="pet-display-mode" aria-label={text("displayMode")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {petDisplayModeSchema.options.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {text(`display.${mode}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {display.failed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {text("displaySaveFailed")}
        </p>
      ) : null}
    </section>
  );
}
