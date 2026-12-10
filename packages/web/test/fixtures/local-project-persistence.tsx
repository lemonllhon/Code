import { lazy, Suspense, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AppSettings, ProjectMutationRequest } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useTabPersistence } from "@/features/app-shell/hooks/useTabPersistence.js";
import { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import {
  TabStoreProvider,
  useTabStore,
  useTabStoreApi,
} from "@/features/app-shell/store/TabStoreProvider.js";
import { buildWorkspaceProjectMenuTabs } from "@/features/sidebar/workspaceProjectMenu.js";
import { useRootWorkspaceActions } from "@/features/app-shell/bootstrap/useRootWorkspaceActions.js";
import { restorePersistedRemoteWorkspaceSessions } from "@/features/app-shell/bootstrap/remoteWorkspaceSessionPersistence.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { platform } from "./git-backup-platform.js";
import "@/styles/index.css";

const Root = lazy(() =>
  import("@/features/app-shell/Root.js").then((module) => ({ default: module.Root })),
);
const origin = new URLSearchParams(location.search).get("settingsOrigin")!;
const pending = () => new Promise<never>(() => {});
const dispose = () => ({ dispose() {} });
const fixture = {
  reads: 0,
  runtimePreferencesSynced: 0,
  modelReads: 0,
  idle: [] as IdleRequestCallback[],
};
Object.assign(window, { __projectFixture: fixture });
// 延迟恢复由测试显式放行，验证真正的 active-first 边界而不是依赖时间等待。
window.requestIdleCallback = (callback) => fixture.idle.push(callback);
window.cancelIdleCallback = () => {
  fixture.idle = [];
};
async function settingsRequest(
  method: string,
  patch?: Partial<AppSettings> | ProjectMutationRequest,
  path = "",
) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(patch ? { body: JSON.stringify(patch) } : {}),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
const stub = new Proxy(
  {},
  {
    get: (_target, property) =>
      String(property).startsWith("on") ? dispose : async () => undefined,
  },
);
const services = new Proxy(
  {
    settingService: {
      get: async () => {
        fixture.reads += 1;
        return settingsRequest("GET");
      },
      update: async (patch: Partial<AppSettings>) => {
        await settingsRequest("POST", patch);
      },
      mutateProject: async (request: ProjectMutationRequest) =>
        settingsRequest("POST", request, "/project-command"),
    },
    broadcastService: { onMessage: dispose, send: async () => {} },
    // 重连订阅是 dynamic event 工厂；普通 on* 桩会令 Root 挂载中断，掩盖持久化验收。
    windowWorkspaceService: { onDynamicReconnectRequested: () => dispose },
    modelSelectionService: {
      onDidChange: dispose,
      getView: () => {
        fixture.modelReads += 1;
        return pending();
      },
    },
    providerSettingsService: { onDidChange: dispose, getView: pending, refresh: async () => {} },
    lcodeAgentService: {
      syncAppRuntimePreferences: async () => {
        fixture.runtimePreferencesSynced += 1;
      },
    },
    fileService: { ensureConversationWorkspace: async () => ({ path: "/fixture/conversation" }) },
  },
  { get: (target, property) => Reflect.get(target, property) ?? stub },
) as unknown as IServiceAccessor;

function RestoreActions() {
  const { intl } = useLCodeIntl();
  const { settings, update } = useSettings();
  const tabs = useTabStore((state) => state.tabs);
  const store = useTabStoreApi();
  const [error, setError] = useState("");
  const restore = useCallback(
    (snapshot: AppSettings) =>
      restorePersistedRemoteWorkspaceSessions({
        settings: snapshot,
        tabStoreApi: store,
        restoreMode: "active-first",
        conversationWorkspacePath: "/fixture/conversation",
      }),
    [store],
  );
  const lifecycle = useTabPersistence({
    settingService: services.settingService,
    restorePersistedSession: restore,
  });
  const actions = useRootWorkspaceActions({
    intl,
    platform,
    services,
    tabStoreApi: store,
    addTab: store.getState().addTab,
    activeWorkspacePath: null,
    activeWorkspaceIdentity: null,
    supportsSettings: true,
    allowOpenWorkspace: true,
    preferDirectoryBrowser: false,
    refreshProviderState: async () => {},
    updateAppSettings: update,
    setOAuthError: () => {},
    setUser: () => {},
  });
  const projects = buildWorkspaceProjectMenuTabs({
    localProjects: settings?.localProjects ?? [],
    workspaceTabs: tabs.filter(isWorkspaceTab).map((tab) => ({ ...tab, label: tab.workspacePath })),
  });
  return (
    <main className="p-4 text-ui-base">
      <output data-testid="full-restore">{String(lifecycle.hasCompletedFullRestore)}</output>
      <output data-testid="tab-count">{tabs.filter(isWorkspaceTab).length}</output>
      <ul data-testid="projects">
        {projects.map((project) => (
          <li key={project.localProjectId ?? project.workspacePath}>
            <button
              onClick={() =>
                void actions.handleSelectProject(project.workspacePath, {
                  localProjectId: project.localProjectId,
                })
              }
            >
              {project.label}
            </button>
          </li>
        ))}
      </ul>
      <button
        onClick={() => {
          const callbacks = fixture.idle.splice(0);
          callbacks.forEach((callback) => callback({ didTimeout: false, timeRemaining: () => 50 }));
        }}
      >
        Complete restore
      </button>
      <button
        onClick={() =>
          void actions
            .handleCreateLocalProject({
              name: "Replacement",
              sourceFolderPaths: ["C:/fixture/other"],
            })
            .catch((cause) => setError(String(cause)))
        }
      >
        Duplicate project
      </button>
      <button
        onClick={() =>
          void (async () => {
            await actions.handleRemoveLocalProject({
              projectId: "fixture-project-a",
              workspacePath: "C:/fixture/app",
            });
            for (const tab of store.getState().tabs.filter(isWorkspaceTab)) {
              if (tab.workspacePath === "C:/fixture/app") store.getState().closeTab(tab.id);
            }
          })()
        }
      >
        Remove project
      </button>
      <output data-testid="error">{error}</output>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale="zh-CN">
    {new URLSearchParams(location.search).has("gatedRoot") ? (
      <Suspense fallback={null}>
        <Root
          services={services}
          platform={platform}
          isDesktop
          restoreSession
          allowRemoteWorkspace={false}
        />
      </Suspense>
    ) : (
      <ServiceProvider services={services}>
        <PlatformProvider platform={platform}>
          <StoreProvider broadcastService={services.broadcastService}>
            <TabStoreProvider>
              <RestoreActions />
            </TabStoreProvider>
          </StoreProvider>
        </PlatformProvider>
      </ServiceProvider>
    )}
  </LCodeIntlProvider>,
);
