import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { _electron } from "playwright-core";
import { createServer } from "vite";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const source = (value) => JSON.stringify(resolve(desktopRoot, value).replaceAll("\\", "/"));
const uiRoot = resolve(desktopRoot, "../ui");

const promptRunRenderer = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { LCodeIntlProvider } from ${source("../ui/src/shared/i18n/IntlProvider.tsx")};
  import { TooltipProvider } from ${source("../ui/src/components/ui/tooltip.tsx")};
  import { ConversationTurnGroup } from ${source("../ui/src/features/conversation/timeline/ConversationTurnGroup.tsx")};
  import { buildConversationTurnRenderUnits } from ${source("../ui/src/features/conversation/timeline/conversationTurnRenderUnits.ts")};
  import { DEFAULT_CODE_PREVIEW_SETTINGS } from ${source("../ui/src/features/preview/model/codePreviewSettings.ts")};
  const context = { workspacePath: "/", sessionId: "fixture", theme: "sepia-light",
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS };
  function PromptRun() {
    const [rows, setRows] = useState([]);
    window.renderPromptRun = setRows;
    return buildConversationTurnRenderUnits(rows, { sessionPhase: "completedSuccess" }).map(unit => (
      <ConversationTurnGroup key={unit.key} unit={unit} context={context} />
    ));
  }
  createRoot(document.getElementById("root")).render(
    <LCodeIntlProvider initialLocale="en-US" resolvedLocale="en-US">
      <TooltipProvider><PromptRun /></TooltipProvider>
    </LCodeIntlProvider>
  );
`;

export async function launchPromptManagementFixture(
  t,
  { promptRun = false, includeCombination = false } = {},
) {
  const cache = join(desktopRoot, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, "prompt-management-e2e-"));
  const project = join(directory, "project");
  const otherProject = join(directory, "other-project");
  const combination = "project-combination:fixture";
  const baseProject = {
    id: "base",
    name: "project",
    primaryFolderPath: project,
    sourceFolderPaths: [project],
  };
  const projectSettings = {
    recentProjects: [project, otherProject],
    ...(includeCombination && {
      projectDefinitions: {
        version: 1,
        projects: [
          baseProject,
          {
            ...baseProject,
            id: combination,
            name: "Project combination",
            baseProjectId: baseProject.id,
            sourceFolderPaths: [project, otherProject],
          },
        ],
      },
    }),
  };
  const libraryPath = join(directory, "prompt-library.json");
  await mkdir(join(project, ".git"), { recursive: true });
  if (includeCombination) {
    await mkdir(join(otherProject, ".git"), { recursive: true });
    await writeFile(
      join(otherProject, "package.json"),
      JSON.stringify({ scripts: { check: "echo fixture" } }),
    );
  }
  let electron, server;
  t.after(async () => {
    await electron?.close();
    await server?.close();
    await cleanupFixtureDirectory(directory);
  });

  await build({
    stdin: {
      resolveDir: desktopRoot,
      contents: `
        import { ipcMain } from "electron";
        import { createPromptFileOperations } from ${source("../services/src/file/promptFiles.ts")};
        const service = createPromptFileOperations(${JSON.stringify(libraryPath)});
        const readers = new Map();
        export function observePromptLibrary(contents) {
          const id = contents.id;
          const reader = createPromptFileOperations(${JSON.stringify(libraryPath)});
          readers.set(id, reader);
          const subscription = reader.onDidChangePromptLibrary(() => {
            if (!contents.isDestroyed()) contents.send("prompt-fixture:changed");
          });
          contents.once("destroyed", () => {
            subscription.dispose();
            readers.delete(id);
          });
        }
        for (const method of ["readInstructionFile", "saveInstructionFile", "readPromptLibrary", "changePromptLibrary"]) {
          ipcMain.handle("prompt-fixture:" + method, (event, ...args) => {
            const owner = method === "readPromptLibrary" ? readers.get(event.sender.id) ?? service : service;
            return owner[method](...args);
          });
        }
      `,
    },
    outfile: join(directory, "service.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron", "koffi"],
  });
  await build({
    stdin: {
      resolveDir: resolve(desktopRoot, "../ui"),
      loader: "tsx",
      contents: promptRun
        ? promptRunRenderer
        : `
        import { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { LCodeIntlProvider } from ${source("../ui/src/shared/i18n/IntlProvider.tsx")};
        import { PlatformProvider } from ${source("../ui/src/shared/hooks/usePlatform.tsx")};
        import { ServiceProvider } from ${source("../ui/src/shared/hooks/useServices.tsx")};
        import { TabStoreProvider } from ${source("../ui/src/features/app-shell/store/TabStoreProvider.tsx")};
        import { PromptManagementSection } from ${source("../ui/src/features/settings/prompts-memory/PromptManagementSection.tsx")};
        import { ModelConfigSelect } from ${source("../ui/src/features/composer/ModelConfigSelect.tsx")};
        import { buildRegistryModelSelectGroups, getPromptBoundModelValues } from ${source("../ui/src/features/settings/providers/model/modelSelectionGroups.ts")};
        import { usePromptLibrary } from ${source("../ui/src/features/settings/prompts-memory/hooks/usePromptLibrary.ts")};
        const demoModel = {
          modelId: "demo-model",
          config: { properties: { inputFormat: { supportsImage: true } } },
          catalog: { name: "demo-model", billing: { kind: "multiplier", multiplier: 0.11 } },
        };
        const modelView = { revision: 1, providers: [
          { providerId: "oauth-test", providerName: "OAuth models", config: { api: { type: "openai-chat-completions" }, access: { type: "oauth-account" } }, models: [demoModel] },
          { providerId: "api-test", providerName: "API models", config: { api: { type: "openai-chat-completions" } }, models: [demoModel] },
        ] };
        function Picker({ workspaceKey }) {
          const { library } = usePromptLibrary(window.promptFixture);
          const modelGroups = buildRegistryModelSelectGroups("glm", modelView, {
            promptBoundModelValues: getPromptBoundModelValues(library, workspaceKey),
          });
          const [value, setValue] = useState("");
          return (
            <ModelConfigSelect modelGroups={modelGroups} normalizedValue={value} triggerLabel="Choose model"
              showManageModelsAction={false} lockReasonMessage="" isItemLocked={() => false}
              onValueChange={setValue} contentSide="bottom" />
          );
        }
        const pickerProject = new URLSearchParams(location.search).get("picker");
        const services = {
          fileService: window.promptFixture,
          settingService: { get: async () => (${JSON.stringify(projectSettings)}) },
          modelSelectionService: {
            onDidChange: () => ({ dispose() {} }),
            getView: async () => ({ revision: 1, providers: [
              { providerId: "oauth-test", providerName: "Demo", config: { access: { type: "oauth-account" } }, models: [{ modelId: "demo-model" }] },
              { providerId: "api-test", providerName: "Demo", config: {}, models: [{ modelId: "demo-model" }] },
            ] }),
          },
        };
        createRoot(document.getElementById("root")).render(
          <LCodeIntlProvider initialLocale="en-US" resolvedLocale="en-US">
            <PlatformProvider platform={{}}><ServiceProvider services={services}><TabStoreProvider>
              <main className="mx-auto max-w-4xl p-4">
                {pickerProject ? <Picker workspaceKey={pickerProject} /> : <>
                  <PromptManagementSection workspaceTabs={[]} />
                  <details><summary>Recorded prompt</summary><pre>Review the changes.</pre></details>
                </>}
              </main>
            </TabStoreProvider></ServiceProvider></PlatformProvider>
          </LCodeIntlProvider>
        );
      `,
    },
    tsconfig: resolve(desktopRoot, "../ui/tsconfig.json"),
    outfile: join(directory, "renderer.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    loader: { ".svg": "dataurl", ".png": "dataurl", ".gif": "dataurl" },
    plugins: [
      {
        name: "fixture-vite-asset-url",
        setup(build) {
          build.onResolve({ filter: /\?url$/ }, ({ path }) => ({
            path,
            namespace: "fixture-asset",
          }));
          build.onLoad({ filter: /.*/, namespace: "fixture-asset" }, () => ({
            contents: 'export default "";',
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env": JSON.stringify({ DEV: false, PROD: true, BASE_URL: "/" }),
    },
  });
  await writeFile(
    join(directory, "preload.cjs"),
    `
    const { contextBridge, ipcRenderer } = require("electron");
    const methods = ["readInstructionFile", "saveInstructionFile", "readPromptLibrary", "changePromptLibrary"];
    contextBridge.exposeInMainWorld("promptFixture", {
      ...Object.fromEntries(methods.map((name) => [
        name, (...args) => ipcRenderer.invoke("prompt-fixture:" + name, ...args),
      ])),
      onDidChangePromptLibrary(listener) {
        const handler = () => listener();
        ipcRenderer.on("prompt-fixture:changed", handler);
        return { dispose: () => ipcRenderer.removeListener("prompt-fixture:changed", handler) };
      },
    });
  `,
  );
  await writeFile(
    join(directory, "index.html"),
    `<!doctype html><html class="theme-sepia-light"><head><meta charset="utf-8"><link rel="stylesheet" href="/@fs/${join(uiRoot, "src/styles/index.css").replaceAll("\\", "/")}"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/renderer.js"></script></body></html>`,
  );
  server = await createServer({
    configFile: false,
    root: directory,
    logLevel: "error",
    plugins: [tailwindcss()],
    server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve(desktopRoot, "../..")] } },
    optimizeDeps: { noDiscovery: true },
  });
  await server.listen();
  await writeFile(
    join(directory, "main.cjs"),
    `
    const { app, BrowserWindow } = require("electron");
    const { join } = require("node:path");
    const { observePromptLibrary } = require("./service.cjs");
    app.on("web-contents-created", (_event, contents) => observePromptLibrary(contents));
    app.setPath("userData", join(__dirname, "profile"));
    app.disableHardwareAcceleration();
    void app.whenReady().then(async () => {
      const window = new BrowserWindow({ show: false, width: 400, height: 700,
        webPreferences: { backgroundThrottling: false, preload: join(__dirname, "preload.cjs") } });
      await window.loadURL(${JSON.stringify(server.resolvedUrls.local[0])});
    });
  `,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  electron = await _electron.launch({
    executablePath: require("electron"),
    args: [join(directory, "main.cjs")],
    env,
  });
  const page = await electron.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.setDefaultTimeout(7_500);
  const openPicker = async (workspaceKey, width) => {
    const windowOpened = electron.waitForEvent("window");
    await electron.evaluate(
      ({ BrowserWindow }, { workspaceKey, width, preload }) => {
        const settings = BrowserWindow.getAllWindows()[0];
        const url = new URL(settings.webContents.getURL());
        url.searchParams.set("picker", workspaceKey);
        const picker = new BrowserWindow({
          show: false,
          width,
          height: 600,
          webPreferences: { preload, backgroundThrottling: false },
        });
        void picker.loadURL(url.href);
      },
      { workspaceKey, width, preload: join(directory, "preload.cjs") },
    );
    const picker = await windowOpened;
    picker.setDefaultTimeout(7_500);
    picker.on("pageerror", (error) => errors.push(error.message));
    try {
      await picker.getByRole("button", { name: "Choose model" }).click();
    } catch (error) {
      const body = await picker.locator("body").innerText();
      throw new Error(`Picker failed to open (${picker.url()}): ${errors.join("; ")} ${body}`, {
        cause: error,
      });
    }
    return picker;
  };
  return { page, project, otherProject, combination, libraryPath, errors, openPicker };
}
