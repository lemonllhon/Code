import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceSidebarFooter } from "@/features/sidebar/WorkspaceSidebarFooter.js";
import {
  LazySettingsPage,
  preloadSettingsPage,
} from "@/features/app-shell/bootstrap/LazySettingsPage.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import {
  TabStoreProvider,
  useTabStore,
  useTabStoreApi,
} from "@/features/app-shell/store/TabStoreProvider.js";
import { StoreProvider, useLCodeStore } from "@/shared/store/StoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { services as defaultServices, origin } from "./sidebar-file-tree-service.js";
import { createSettingsProjectManagementFixture } from "./settings-project-management.js";
import { platform } from "./git-backup-platform.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
const projectManagement = params.has("projectManagement");
const services = projectManagement ? createSettingsProjectManagementFixture() : defaultServices;
const locale = params.get("lang") === "en" ? "en-US" : "zh-CN";
localStorage.setItem("lcode-theme", params.get("theme") ?? "zai-dark");
const noop = () => {};
const openCreateProject = projectManagement ? async () => {} : undefined;
let workspaceMounts = 0;

function WorkspaceDraft() {
  const [mounts, setMounts] = useState(0);
  useEffect(() => setMounts(++workspaceMounts), []);
  return (
    <div className="flex-1 p-4">
      <label>
        Workspace draft
        <textarea data-testid="workspace-draft" defaultValue="Retained workspace draft" />
      </label>
      <output data-testid="workspace-mounts">{mounts}</output>
    </div>
  );
}

function Fixture() {
  const tabStore = useTabStoreApi();
  const activeKind = useTabStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.kind ?? "empty",
  );
  const theme = useLCodeStore((state) => state.theme);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!params.has("empty")) tabStore.getState().addTab(origin);
    setReady(true);
  }, [tabStore]);
  const settingsOpen = activeKind === "settings";
  return (
    <main className="relative h-full text-foreground" data-active-nav={activeKind}>
      <div
        className="flex h-full flex-col"
        style={{ opacity: settingsOpen ? 0 : 1, pointerEvents: settingsOpen ? "none" : undefined }}
        aria-hidden={settingsOpen}
        inert={settingsOpen ? true : undefined}
      >
        {params.has("empty") ? null : <WorkspaceDraft />}
        {ready ? (
          <WorkspaceSidebarFooter
            theme={theme}
            localeMenuValue={locale}
            onLocaleChange={noop}
            onThemeChange={noop}
            settingsButtonMode={params.has("back") ? "back" : "settings"}
            onSettingsButtonIntent={preloadSettingsPage}
            onSettingsButtonClick={params.has("back") ? noop : tabStore.getState().openSettingsTab}
          />
        ) : null}
      </div>
      {settingsOpen ? (
        <div className="absolute inset-0 z-10">
          <LazySettingsPage
            isDesktop={false}
            onCreateProject={openCreateProject}
            onBack={() => {
              const state = tabStore.getState();
              if (state.activeTabId) state.closeTab(state.activeTabId);
            }}
          />
        </div>
      ) : null}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={locale}>
            <TooltipProvider>
              <Fixture />
              {projectManagement && <ConfirmDialogHost />}
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
