import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  ThemeHeroVisual,
  useResolvedThemeHeroPalette,
} from "@/features/app-shell/OpenWorkspacePageThemeHero.js";

export function OnboardingWelcomeAsciiVisual() {
  const { intl } = useLCodeIntl();
  const palette = useResolvedThemeHeroPalette();

  return (
    <ThemeHeroVisual
      className="h-full min-h-0 rounded-xl"
      contentClassName="flex h-full items-center justify-center px-4"
    >
      <div className="space-y-4 text-center">
        <div className="space-y-2">
          <p
            className={cn("text-ui-xl font-semibold leading-tight tracking-tight", palette.heading)}
          >
            {intl.formatMessage({ id: "projectSelector.heroTitle" })}
          </p>
          <p className={cn("mx-auto text-ui-base leading-6", palette.description)}>
            {intl.formatMessage({ id: "projectSelector.heroDescription" })}
          </p>
        </div>
      </div>
    </ThemeHeroVisual>
  );
}
