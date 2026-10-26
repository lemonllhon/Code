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
import { AppearanceGroup } from "./AppearanceGroup.js";

export function PetSettingsSection() {
  const { intl } = useLCodeIntl();
  const display = usePetDisplaySettings();
  const text = (key: string) => intl.formatMessage({ id: `petMarket.${key}` });
  if (display.remoteControl) return null;
  return (
    <AppearanceGroup
      title={text("settings")}
      description={text("description")}
      testId="pet-settings"
      actions={
        <>
          <CodexPetImporter />
          <PetMarketLauncher />
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-ui-caption text-foreground-subtle">{text("displayMode")}</span>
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
      </div>
      {display.failed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {text("displaySaveFailed")}
        </p>
      ) : null}
    </AppearanceGroup>
  );
}
