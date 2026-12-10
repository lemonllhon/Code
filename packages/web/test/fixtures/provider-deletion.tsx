import "@/styles/index.css";
import { createRoot } from "react-dom/client";
import type { IPlatformService } from "@lcode/shared";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ModelProviderSection } from "@/features/settings/providers/ModelProviderSection.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { applyTheme } from "@/styles/useTheme.js";
import { createProviderDeletionFixtureServices } from "./provider-deletion-services.js";

const params = new URLSearchParams(location.search);
const { services, bridge } = createProviderDeletionFixtureServices();
Object.assign(window, { __providerDeletion: bridge });

applyTheme((params.get("theme") ?? "zai-dark") as Parameters<typeof applyTheme>[0]);

createRoot(document.getElementById("root")!).render(
  <PlatformProvider
    platform={
      {
        openExternal: async () => {},
        syncAppSettings: () => {},
      } as unknown as IPlatformService
    }
  >
    <ServiceProvider services={services}>
      <LCodeIntlProvider initialLocale={params.get("locale") === "en-US" ? "en-US" : "zh-CN"}>
        <TooltipProvider>
          <main className="h-dvh min-w-0 overflow-auto bg-background p-3 text-foreground">
            <ModelProviderSection workspacePath="/fixture/provider-deletion" />
          </main>
          <ConfirmDialogHost />
        </TooltipProvider>
      </LCodeIntlProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
