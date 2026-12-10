import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { petActions, PetSpriteFrame } from "./PetSprite.js";
import type { usePetImage } from "@/features/pet-market/hooks/usePetMarket.js";

export function PetActionPreviewGrid({
  id,
  media,
}: {
  id: string;
  media: ReturnType<typeof usePetImage>["media"];
}) {
  const { intl } = useLCodeIntl();
  return (
    <div data-testid="pet-action-grid" className="grid w-full grid-cols-3 gap-2">
      {petActions.map((action) => {
        const label = intl.formatMessage({ id: `petMarket.action.${action}` });
        return (
          <div
            key={action}
            data-testid="pet-action-preview"
            data-action={action}
            title={label}
            role="img"
            aria-label={label}
            tabIndex={0}
            className="flex min-w-0 flex-col items-center gap-1 rounded-md p-1 focus-visible:outline-2 focus-visible:outline-brand"
          >
            <PetSpriteFrame id={id} media={media} size={64} animated action={action} />
            <span className="text-center text-ui-xs text-foreground-subtle">{label}</span>
          </div>
        );
      })}
    </div>
  );
}
