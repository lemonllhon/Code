import { createRoot } from "react-dom/client";
import { LCODE_PRODUCT_FLAVOR } from "@lcode/shared";
import { WorkspaceHelpMenuButton } from "@/features/app-shell/header/WorkspaceHelpMenuButton.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale={locale}>
    <PlatformProvider platform={platform}>
      <TooltipProvider>
        <main data-product-flavor={LCODE_PRODUCT_FLAVOR}>
          <WorkspaceHelpMenuButton isDesktop={params.get("platform") === "desktop"} />
        </main>
      </TooltipProvider>
    </PlatformProvider>
  </LCodeIntlProvider>,
);
