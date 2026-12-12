import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { projectCombinationId, type LspServer } from "@lcode/shared";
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
const services = {
  ...(projectManagement ? createSettingsProjectManagementFixture() : defaultServices),
};
const lsp = params.has("lsp");
if (lsp) {
  let enabled = false;
  let trusted = false;
  let servers: LspServer[] | null = null;
  let reloaded = false;
  let conflict = params.has("conflict");
  let fail = params.has("fail");
  const root = "/fixture/canonical-workspace";
  services.settingService = {
    ...services.settingService,
    async getLspSettings({ workspacePath }) {
      if (workspacePath !== origin || params.has("remote")) throw new Error("unexpected target");
      if (fail) {
        fail = false;
        throw new Error("fixture read error");
      }
      return {
        enabled,
        trusted,
        root,
        source: servers ? "explicit" : "automatic",
        servers: servers?.map(({ id }) => ({ id, status: "available" as const })) ?? [
          { id: "typescript", status: !enabled ? "disabled" : trusted ? "available" : "untrusted" },
          { id: "gopls", status: reloaded ? "available" : "missing", detail: "go" },
        ],
      };
    },
    async getLspServerConfig(target) {
      if (target.root !== root || target.workspacePath !== origin) throw new Error("wrong target");
      return { revision: "a".repeat(64), servers };
    },
    async updateLspSettings(request) {
      if (request.root !== root || request.workspacePath !== origin) throw new Error("wrong root");
      if (request.kind === "servers") {
        if (request.revision !== "a".repeat(64)) throw new Error("wrong revision");
        if (conflict) {
          conflict = false;
          return "conflict";
        }
        servers = request.value;
      } else if (request.kind === "reload") reloaded = true;
      else if (request.kind === "trusted") trusted = request.value;
      else enabled = request.value;
    },
  };
}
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
    if (!params.has("empty")) {
      tabStore
        .getState()
        .addTab(origin, lsp && params.has("remote") ? { remoteSessionId: "fixture" } : undefined);
      if (lsp && params.has("samePath")) {
        tabStore.getState().addTab(origin, {
          remoteSessionId: "remote",
          workspaceIdentity: "ssh://remote/fixture/file-project",
        });
      }
      if (lsp && params.has("combination")) {
        tabStore.getState().addTab(origin, { localProjectId: projectCombinationId("fixture") });
        if (tabStore.getState().tabs.length !== 2) throw new Error("missing base tab");
      }
    }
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
            isDesktop={lsp && !params.has("web")}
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
