import type { ReactNode } from "react";
import type { IServiceAccessor } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { platform } from "./git-backup-platform.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
const broadcast = { send: async () => {}, onMessage: () => ({ dispose() {} }) };
export function WorktreeFixtureProviders({
  services,
  children,
}: {
  services: IServiceAccessor;
  children: ReactNode;
}) {
  return (
    <PlatformProvider platform={platform}>
      <ServiceProvider services={services}>
        <StoreProvider broadcastService={broadcast}>
          <TabStoreProvider>
            <LCodeIntlProvider
              initialLocale={location.search.includes("english") ? "en-US" : "zh-CN"}
            >
              <TooltipProvider>
                {children}
                <ConfirmDialogHost />
              </TooltipProvider>
            </LCodeIntlProvider>
          </TabStoreProvider>
        </StoreProvider>
      </ServiceProvider>
    </PlatformProvider>
  );
}
