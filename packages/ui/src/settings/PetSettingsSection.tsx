import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PetMarketLauncher } from "@/pet-market/PetMarketDialog.js";
import { CodexPetImporter } from "@/pet-market/CodexPetImporter.js";

export function PetSettingsSection() {
  const { intl } = useLCodeIntl();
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
    </section>
  );
}
