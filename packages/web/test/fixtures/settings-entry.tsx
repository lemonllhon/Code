import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { RemoteProjectDevicesProvider } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { projectCombinationId, type LspOptionalId, type LspSettingsSnapshot } from "@lcode/shared";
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
  let enabled = params.has("ready");
  let trusted = params.has("ready");
  let explicit = params.has("explicit");
  let revision = "a".repeat(64);
  const switchedOff = new Set<string>();
  const installed = new Set<LspOptionalId>(params.has("mavenMissing") ? ["jdtls"] : []);
  const sdk = new Map<LspOptionalId, string>([
    ["csharp-ls", "10.0.405"],
    ...(params.has("mavenMissing") ? ([["jdtls", "21.0.13"]] as const) : []),
  ]);
  let mavenMissing = params.has("mavenMissing");
  const managedSdks = new Set<LspOptionalId>();
  const builtIn =
    "typescript,react,vue,yaml,xml,basedpyright,phpantom,gopls,rust-analyzer,clangd".split(",");
  const optional: LspOptionalId[] = ["jdtls", "csharp-ls", "dart"];
  const directory = "/fixture/offline archives";
  platform.selectDirectory = async () => directory;
  let holdInstall = params.has("holdInstall");
  let autoFetchDependencies = params.has("autoFetchFetching");
  let dependencyStates: LspSettingsSnapshot["dependencyStatus"][] = params.has("autoFetchFetching")
    ? ["fetching"]
    : [];
  let livePrimaryDependencyStatus: LspSettingsSnapshot["dependencyStatus"] = params.has(
    "autoFetchFetching",
  )
    ? "fetching"
    : undefined;
  let liveConfigRevision: string | undefined;
  let failLiveStatuses = false;
  const dynamicStatusListeners = new Set<() => void>();
  window.addEventListener("push-lsp-primary-status", (event) => {
    const detail = (
      event as CustomEvent<{
        dependencyStatus?: LspSettingsSnapshot["dependencyStatus"];
        failLiveStatuses?: boolean;
        configRevision?: string;
        trusted?: boolean;
        enabled?: boolean;
        mavenMissing?: boolean;
      }>
    ).detail;
    if (detail && "failLiveStatuses" in detail) {
      failLiveStatuses = Boolean(detail.failLiveStatuses);
    }
    if (detail && "dependencyStatus" in detail) {
      livePrimaryDependencyStatus = detail.dependencyStatus;
      dependencyStates = detail.dependencyStatus ? [detail.dependencyStatus] : [];
    }
    if (detail && "configRevision" in detail) {
      liveConfigRevision = detail.configRevision;
    }
    if (detail && "trusted" in detail && typeof detail.trusted === "boolean") {
      trusted = detail.trusted;
    }
    if (detail && "enabled" in detail && typeof detail.enabled === "boolean") {
      enabled = detail.enabled;
    }
    if (detail && "mavenMissing" in detail && typeof detail.mavenMissing === "boolean") {
      mavenMissing = detail.mavenMissing;
    }
    dynamicStatusListeners.forEach((listener) => listener());
  });
  let failRecheck = params.has("failRecheck");
  let updates = 0;
  let reloaded = false;
  let conflict = params.has("conflict");
  let fail = params.has("fail");
  const root = "/fixture/canonical-workspace";
  const sdkPath = "/fixture/sdk";
  let sdkTrusted = false;
  const extraPaths = new Map<string, boolean>([
    ["/fixture/lcodeplugins", false],
    ["/fixture/magpie", false],
    ["/fixture/chromium", false],
  ]);
  const baseSettings = services.settingService;
  services.settingService = {
    ...services.settingService,
    async get() {
      const original = await baseSettings.get();
      if (params.has("multiProjects")) {
        const member = (id: string, path: string, label: string) => ({
          id,
          path,
          enabled: true,
          label,
          role: "",
          description: "",
        });
        const projects = [
          {
            id: projectCombinationId("fixture"),
            name: "Lcode",
            revision: 1,
            primaryFolderPath: origin,
            sourceFolderPaths: [origin, sdkPath],
          },
          {
            id: projectCombinationId("plugins"),
            name: "插件",
            revision: 1,
            primaryFolderPath: "/fixture/lcodeplugins",
            sourceFolderPaths: ["/fixture/lcodeplugins", origin, "/fixture/magpie"],
            members: [
              member("m-plugins", "/fixture/lcodeplugins", "lcodeplugins"),
              member("m-zcode", origin, "zcode-full"),
              member("m-magpie", "/fixture/magpie", "magpie"),
            ],
          },
          {
            id: "proj-chromium",
            name: "CompileChromium",
            revision: 1,
            primaryFolderPath: "/fixture/chromium",
            sourceFolderPaths: ["/fixture/chromium"],
          },
        ];
        return { ...original, projectDefinitions: { version: 1, projects } };
      }
      if (!params.has("combination")) return original;
      return {
        ...original,
        localProjects: [
          {
            id: projectCombinationId("fixture"),
            name: "Fixture",
            primaryFolderPath: origin,
            sourceFolderPaths: params.has("members") ? [origin, sdkPath] : [origin],
          },
        ],
      };
    },
    onDynamicLspWorkspaceStatusesChanged: () => (listener: () => void) => {
      dynamicStatusListeners.add(listener);
      return { dispose: () => dynamicStatusListeners.delete(listener) };
    },
    async getLspWorkspaceStatuses({ workspacePaths }) {
      if (failLiveStatuses) throw new Error("live status read error");
      return workspacePaths.map((workspacePath) => {
        if (workspacePath !== sdkPath && workspacePath !== origin && !extraPaths.has(workspacePath))
          throw new Error("outside project");
        return {
          workspacePath,
          root: workspacePath === origin ? root : workspacePath,
          enabled,
          trusted:
            workspacePath === origin
              ? trusted
              : workspacePath === sdkPath
                ? sdkTrusted
                : Boolean(extraPaths.get(workspacePath)),
          running: false,
          ...(liveConfigRevision ? { configRevision: liveConfigRevision } : {}),
          ...(workspacePath === origin &&
          autoFetchDependencies &&
          enabled &&
          trusted &&
          livePrimaryDependencyStatus
            ? { dependencyStatus: livePrimaryDependencyStatus }
            : {}),
        };
      });
    },
    async getLspSettings({ workspacePath }) {
      if (workspacePath !== origin || params.has("remote")) throw new Error("unexpected target");
      if (fail) {
        fail = false;
        throw new Error("fixture read error");
      }
      const base = { enabled, trusted, root, autoFetchDependencies };
      if (params.has("legacyProbe")) {
        // 模拟旧 Host 的实际响应：没有全局偏好，仍可能带清单。
        Reflect.deleteProperty(base, "autoFetchDependencies");
        Object.assign(base, { cargoManifests: ["Cargo.toml"] });
      }
      if (explicit) {
        return {
          ...base,
          source: "explicit",
          revision,
          servers: params.has("emptyList") ? [] : [{ id: "legacy-private", status: "available" }],
        };
      }
      function status(
        id: string,
        missing: boolean,
      ): NonNullable<LspSettingsSnapshot["servers"]>[number] {
        const off = switchedOff.has(id);
        return {
          id,
          switchedOff: off,
          status: missing
            ? "missing"
            : !enabled || off
              ? "disabled"
              : trusted
                ? "available"
                : "untrusted",
        };
      }
      livePrimaryDependencyStatus =
        dependencyStates.length > 1 ? dependencyStates.shift() : dependencyStates[0];
      if (livePrimaryDependencyStatus === "ready") mavenMissing = false;
      const showMavenMissing =
        mavenMissing &&
        enabled &&
        trusted &&
        !switchedOff.has("jdtls") &&
        installed.has("jdtls") &&
        sdk.has("jdtls");
      const showMavenObservability =
        params.has("mavenMissing") &&
        enabled &&
        trusted &&
        !switchedOff.has("jdtls") &&
        installed.has("jdtls") &&
        sdk.has("jdtls");
      return {
        ...base,
        source: "automatic",
        dependencyStatus: livePrimaryDependencyStatus,
        ...(showMavenMissing ? { mavenDependenciesMissing: true } : {}),
        ...(showMavenObservability
          ? {
              mavenStatus: {
                localRepository: "/fixture/m2/repository",
                mode: showMavenMissing ? ("synthetic" as const) : ("m2e" as const),
                missingCount: showMavenMissing ? 3 : 0,
                missingExamples: showMavenMissing
                  ? ["org.springframework.boot:spring-boot-starter-web", "org.slf4j:slf4j-api"]
                  : [],
              },
            }
          : {}),
        servers: [
          ...builtIn.map((id) =>
            status(
              id,
              (id === "gopls" && !reloaded) ||
                (id === "rust-analyzer" && params.has("missingRust")),
            ),
          ),
          ...optional.map((id) => ({
            ...status(id, !installed.has(id) || !sdk.has(id)),
            ...(params.has("legacyProbe")
              ? {}
              : {
                  packInstalled: installed.has(id),
                  managed: installed.has(id) && !params.has("unmanaged"),
                  managedSdk: id !== "dart" ? managedSdks.has(id) : undefined,
                  sdkVersion: sdk.get(id),
                  sdkSource:
                    id !== "dart" && sdk.has(id)
                      ? managedSdks.has(id)
                        ? "managed"
                        : "system"
                      : undefined,
                }),
          })),
          status("unknown-id", false),
        ],
      };
    },
    async updateLspSettings(request) {
      document.body.dataset.lspUpdates = String(++updates);
      if (
        request.kind === "trusted" &&
        request.workspacePath === sdkPath &&
        request.root === sdkPath
      ) {
        sdkTrusted = request.value;
        return;
      }
      if (
        request.kind === "trusted" &&
        extraPaths.has(request.workspacePath) &&
        request.root === request.workspacePath
      ) {
        extraPaths.set(request.workspacePath, request.value);
        return;
      }
      if (
        request.kind === "enabled" &&
        (request.workspacePath === sdkPath || extraPaths.has(request.workspacePath))
      ) {
        enabled = request.value;
        return;
      }
      if (request.root !== root || request.workspacePath !== origin) throw new Error("wrong root");
      if (request.kind === "restore") {
        if (!explicit || request.revision !== revision) throw new Error("wrong revision");
        if (conflict) {
          conflict = false;
          revision = "b".repeat(64);
          return "conflict";
        }
        explicit = false;
      } else if (request.kind === "server") {
        if (request.value) switchedOff.delete(request.id);
        else switchedOff.add(request.id);
      } else if (request.kind === "autoFetchDependencies") {
        document.body.dataset.lspDependency = JSON.stringify(request);
        autoFetchDependencies = request.value;
        dependencyStates = request.value ? ["checking", "fetching", "failed"] : [];
        livePrimaryDependencyStatus = dependencyStates[0];
      } else if (request.kind === "retryDependencies") {
        document.body.dataset.lspDependency = JSON.stringify(request);
        if (!autoFetchDependencies || dependencyStates[0] !== "failed")
          throw new Error("bad retry");
        dependencyStates = ["ready"];
        livePrimaryDependencyStatus = "ready";
      } else if (request.kind === "package") {
        const { id, action } = request;
        document.body.dataset.lspPackage = `${id}:${action}`;
        if (action === "install" && holdInstall) {
          holdInstall = false;
          await new Promise<void>((resolve) => {
            window.addEventListener("release-install", () => resolve(), { once: true });
          });
          return "network";
        }
        if (action === "import" && request.directory !== directory) return "invalidArchive";
        if (action === "uninstall") {
          installed.delete(id);
          if (id === "dart") sdk.delete(id);
        } else if (action === "uninstallDependency") {
          managedSdks.delete(id);
          sdk.delete(id);
        } else if (action === "dependency") {
          sdk.set(id, "21.0.13");
          managedSdks.add(id);
        } else {
          installed.add(id);
          if (id === "dart") sdk.set(id, "3.14.3");
        }
        if (failRecheck) {
          failRecheck = false;
          fail = true;
        }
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
  useEffect(() => {
    if (!lsp) return;
    const switchTarget = () => {
      tabStore.getState().addTab("/fixture/other", { remoteSessionId: "other" });
      tabStore.getState().openSettingsTab();
    };
    window.addEventListener("switch-lsp-target", switchTarget);
    return () => window.removeEventListener("switch-lsp-target", switchTarget);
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

function ProjectManagementFixture() {
  const tabStore = useTabStoreApi();
  const noopAsync = async () => {};
  const reconnectWorkspace = async (key: string) => {
    const ready = Promise.withResolvers<void>();
    Object.assign(globalThis, { reconnectKey: key, finishReconnect: ready.resolve });
    await ready.promise;
    if (!key.includes("fixture-ssh")) throw new Error("Offline");
    const registry = useRemoteWorkspaceSessionStore.getState();
    const sessionId = "project-management-session";
    registry.registerSession({
      sessionId,
      services: {
        ...services,
        lcodeTaskService: {
          ...services.lcodeTaskService,
          releaseWorkspacePreparation: async () => {
            const open = tabStore
              .getState()
              .tabs.some((tab) => "workspaceIdentity" in tab && tab.workspaceIdentity === key);
            Object.assign(globalThis, { releasedBeforeClose: open });
          },
        },
      },
    });
    registry.bindWorkspaceIdentity(key, sessionId);
  };
  return (
    <RemoteProjectDevicesProvider
      value={{
        suspended: true,
        manage() {},
        reconnectWorkspace,
        model: {
          devices: [],
          connectingKeys: [],
          logs: {},
          onNew() {},
          onConfigure: noopAsync,
          onReconnect: noopAsync,
          onDisconnect: noopAsync,
          onRemove: noopAsync,
          onOpenProject: noopAsync,
        },
      }}
    >
      <Fixture />
    </RemoteProjectDevicesProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={locale}>
            <TooltipProvider>
              {projectManagement ? <ProjectManagementFixture /> : <Fixture />}
              {(projectManagement || lsp) && <ConfirmDialogHost />}
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
