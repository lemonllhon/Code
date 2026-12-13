import { PawPrint } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PetMarketLauncher } from "@/features/pet-market/PetMarketDialog.js";
import { CodexPetImporter } from "@/features/pet-market/CodexPetImporter.js";
import { petDisplayModeSchema } from "@lcode/shared";
import { usePetDisplaySettings } from "@/features/pet-market/hooks/usePetDisplaySettings.js";
import { usePetMarket } from "@/features/pet-market/hooks/usePetMarket.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { AppearanceGroup } from "@/features/settings/appearance/AppearanceGroup.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";

export function PetSettingsSection() {
  const { intl } = useLCodeIntl();
  const display = usePetDisplaySettings();
  const market = usePetMarket();
  const text = (key: string) => intl.formatMessage({ id: `petMarket.${key}` });
  if (display.remoteControl) return null;
  const activePet = market.library.items.find((item) => item.id === market.library.activeId);
  return (
    <AppearanceGroup
      icon={<PawPrint />}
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
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-ui-sm text-foreground-subtle">{text("displayMode")}</span>
          <Select
            value={display.mode}
            disabled={display.busy}
            onValueChange={(value) => void display.save(value)}
          >
            <SelectTrigger
              size="lg"
              data-testid="pet-display-mode"
              aria-label={text("displayMode")}
            >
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
        {market.supported ? (
          activePet ? (
            <div
              data-testid="pet-active-summary"
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              <span className="min-w-0 truncate text-ui-caption text-foreground-subtle">
                {intl.formatMessage(
                  {
                    id:
                      display.mode === "off"
                        ? "petMarket.currentPetHidden"
                        : "petMarket.currentPet",
                  },
                  { name: activePet.name },
                )}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={market.busy}
                onClick={() => void market.execute({ action: "select", id: null })}
              >
                {text("deactivate")}
              </Button>
            </div>
          ) : (
            <span
              data-testid="pet-active-summary"
              className="text-ui-caption text-foreground-subtle"
            >
              {text("noActivePet")}
            </span>
          )
        ) : null}
      </div>
      {display.failed ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {text("displaySaveFailed")}
        </SettingsNotice>
      ) : null}
    </AppearanceGroup>
  );
}
