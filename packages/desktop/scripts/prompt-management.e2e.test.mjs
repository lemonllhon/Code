import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import tailwindcss from "@tailwindcss/vite";
import { _electron } from "playwright-core";
import { createServer } from "vite";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const source = (value) => JSON.stringify(resolve(desktopRoot, value).replaceAll("\\", "/"));
const uiRoot = resolve(desktopRoot, "../ui");

test(
  "prompt settings distinguish rules from model prompts and keep editor actions visible",
  {
    timeout: 150_000,
  },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "prompt-management-e2e-"));
    const project = join(directory, "project");
    const libraryPath = join(directory, "prompt-library.json");
    await mkdir(join(project, ".git"), { recursive: true });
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
        for (const [method, call] of Object.entries(service)) {
          ipcMain.handle("prompt-fixture:" + method, (_event, ...args) => call(...args));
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
        contents: `
        import { createRoot } from "react-dom/client";
        import { LCodeIntlProvider } from ${source("../ui/src/i18n/IntlProvider.tsx")};
        import { PlatformProvider } from ${source("../ui/src/hooks/usePlatform.tsx")};
        import { ServiceProvider } from ${source("../ui/src/hooks/useServices.tsx")};
        import { TabStoreProvider } from ${source("../ui/src/store/TabStoreProvider.tsx")};
        import { PromptManagementSection } from ${source("../ui/src/settings/PromptManagementSection.tsx")};
        const services = {
          fileService: window.promptFixture,
          settingService: { get: async () => ({ recentProjects: [${JSON.stringify(project)}] }) },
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
                <PromptManagementSection workspaceTabs={[]} />
                <details><summary>Recorded prompt</summary><pre>Review the changes.</pre></details>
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
      format: "iife",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
    await writeFile(
      join(directory, "preload.cjs"),
      `
    const { contextBridge, ipcRenderer } = require("electron");
    const methods = ["readInstructionFile", "saveInstructionFile", "readPromptLibrary", "changePromptLibrary"];
    contextBridge.exposeInMainWorld("promptFixture", Object.fromEntries(methods.map((name) => [
      name, (...args) => ipcRenderer.invoke("prompt-fixture:" + name, ...args),
    ])));
  `,
    );
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><html class="theme-sepia-light"><head><meta charset="utf-8"><link rel="stylesheet" href="/@fs/${join(uiRoot, "src/styles.css").replaceAll("\\", "/")}"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/renderer.js"></script></body></html>`,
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
    require("./service.cjs");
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
    await page.emulateMedia({ reducedMotion: "reduce" });
    page.setDefaultTimeout(7_500);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const scope = page.getByRole("combobox", { name: "Scope" });
    await scope.selectOption(project);
    assert.ok(
      await scope.evaluate((element) => {
        const label = element.previousElementSibling.getBoundingClientRect();
        const select = element.getBoundingClientRect();
        return (
          label.right <= select.left &&
          Math.abs(label.y + label.height / 2 - select.y - select.height / 2) < 2
        );
      }),
    );
    const rules = page.getByRole("tab", { name: "Project rules" });
    const prompts = page.getByRole("tab", { name: "Model prompts" });
    await rules.click();
    assert.equal(await rules.getAttribute("aria-selected"), "true");
    assert.equal(await prompts.getAttribute("aria-selected"), "false");
    await page.getByText("AGENTS.md supplies standing project rules", { exact: false }).waitFor();
    await page.getByRole("textbox", { name: "AGENTS.md" }).fill("Run tests before committing.");
    await page.getByRole("button", { name: "Create instructions file" }).click();
    await page.getByRole("button", { name: "Save rules file", exact: true }).waitFor();
    assert.equal(
      await readFile(join(project, "AGENTS.md"), "utf8"),
      "Run tests before committing.",
    );
    await prompts.click();
    await page.getByText("Project rules take precedence", { exact: false }).waitFor();
    const autoApply = page.getByRole("switch", { name: "Automatically apply to running chats" });
    assert.equal(await autoApply.getAttribute("aria-checked"), "true");
    await autoApply.click();
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).autoApplyDisabledProjects.length === 1,
    );
    await autoApply.click();
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).autoApplyDisabledProjects.length === 0,
    );

    await page.getByRole("button", { name: "New group" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Group name" }).fill("Reviews");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Add prompt to Reviews" }).click();
    const content = dialog.getByRole("tab", { name: "Content", exact: true });
    const bindings = dialog.getByRole("tab", { name: "Model bindings" });
    const versions = dialog.getByRole("tab", { name: "Versions" });
    const footer = dialog.locator('[data-slot="dialog-footer"]:visible');
    const save = footer.getByRole("button", { name: "Save prompt" });
    const textArea = dialog.getByRole("textbox", { name: "Markdown content" });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Review");
    const originalBody = Array.from({ length: 60 }, (_, index) => `Review item ${index + 1}`).join(
      "\n",
    );
    await textArea.fill(originalBody);
    await page.mouse.click(4, 4);
    assert.equal(await textArea.inputValue(), originalBody);
    await save.click();
    await footer.getByText("Saved", { exact: true }).waitFor();
    await versions.click();
    await dialog.getByRole("button", { name: "Version 1", exact: true }).waitFor();
    await bindings.click();
    await dialog.getByRole("button", { name: "Bind model" }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const leaf = page.getByRole("button", { name: "Review", exact: true });
    await leaf.hover();
    const hover = page.getByTestId("prompt-hover-body");
    await hover.waitFor({ state: "visible" });
    assert.equal(await hover.evaluate((element) => element.scrollTop), 0);
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 302);
    await page.waitForFunction(
      () => document.querySelector("[data-testid=prompt-hover-body]")?.scrollTop > 100,
    );
    assert.equal(await page.evaluate(() => window.scrollY), before);
    assert.match(await hover.innerText(), /Review item 60/);
    await leaf.click();
    assert.match(await dialog.innerText(), /Review item 60/);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Edit prompt Review" }).click();
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill(originalBody + "\nDraft");
    assert.equal(await save.isEnabled(), true);
    await page.setViewportSize({ width: 390, height: 440 });
    await save.scrollIntoViewIfNeeded();
    const position = await save.boundingBox();
    const editorBox = await dialog.boundingBox();
    assert.ok(
      position && editorBox && position.y + position.height <= editorBox.y + editorBox.height,
    );
    assert.ok(
      await textArea.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop > 0;
      }),
    );
    assert.deepEqual(await save.boundingBox(), position);
    await page.setViewportSize({ width: 400, height: 700 });
    await bindings.click();
    await content.click();
    assert.equal(
      await dialog.getByRole("textbox", { name: "Markdown content" }).inputValue(),
      originalBody + "\nDraft",
    );
    await bindings.click();
    await dialog.getByRole("button", { name: "Bind model" }).click();
    const form = page
      .locator("form")
      .filter({ has: page.getByRole("textbox", { name: "Plan name" }) });
    assert.equal(
      await form.getByRole("combobox", { name: "Model", exact: true }).isDisabled(),
      true,
    );
    await form.getByRole("combobox", { name: "Provider connection" }).selectOption({
      label: "Demo · OAuth",
    });
    await form.getByRole("combobox", { name: "Model", exact: true }).selectOption("demo-model");
    await form.getByRole("combobox", { name: "Prompt version" }).selectOption("1");
    await page.mouse.click(4, 4);
    assert.equal(await bindings.getAttribute("aria-selected"), "true");
    await versions.click();
    await bindings.click();
    assert.equal(
      await form.getByRole("combobox", { name: "Model", exact: true }).inputValue(),
      "demo-model",
    );
    await footer.getByRole("button", { name: "Save binding" }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 1,
    );
    await page.getByRole("button", { name: "Bind model" }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Add prompt to Reviews" }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("API review");
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill("Review the API.");
    await dialog.getByRole("button", { name: "Save prompt" }).click();
    await bindings.click();
    await page.getByRole("button", { name: "Bind model" }).click();
    const apiForm = form;
    await apiForm.getByRole("combobox", { name: "Provider connection" }).selectOption({
      label: "Demo · API",
    });
    await apiForm.getByRole("combobox", { name: "Model", exact: true }).selectOption("demo-model");
    await footer.getByRole("button", { name: "Save binding" }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 2,
    );
    await apiForm.waitFor({ state: "hidden" });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const fallback = page.getByRole("combobox", { name: "When the model has no binding" });
    await fallback.selectOption({ label: "Project default · Reviews / Review" });
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).projectFallbacks[0]?.fallback.kind ===
        "prompt",
    );
    await fallback.selectOption({ label: "No model prompt" });
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).projectFallbacks.length === 0,
    );
    await page.getByRole("button", { name: "Edit group Reviews" }).click();
    await dialog
      .getByRole("combobox", { name: "Group default prompt" })
      .selectOption({ label: "Review" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await fallback.selectOption({ label: "Group default · Reviews" });
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).projectFallbacks[0]?.fallback.kind ===
        "group",
    );
    await page.getByRole("button", { name: "Edit group Reviews" }).click();
    await dialog.getByRole("textbox", { name: "Group name" }).fill("Code review");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const group = page.getByRole("button", { name: "Code review", exact: true });
    await group.click();
    await leaf.waitFor({ state: "hidden" });
    await group.click();
    await page.getByRole("button", { name: "Edit prompt Review" }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Review new");
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill("Review the diff.");
    await save.click();
    await footer.getByText("Saved", { exact: true }).waitFor();
    assert.equal(await save.isDisabled(), true);
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    const oauthPrompt = library.prompts.find((prompt) => prompt.title === "Review new");
    const apiPrompt = library.prompts.find((prompt) => prompt.title === "API review");
    assert.deepEqual(oauthPrompt.folders, ["Code review"]);
    assert.equal(oauthPrompt.versions.length, 2);
    assert.equal(library.plans[0].promptId, oauthPrompt.id);
    assert.equal(library.plans[0].selection.providerId, "oauth-test");
    assert.equal(library.plans[0].version, 1);
    assert.equal(library.plans[1].promptId, apiPrompt.id);
    assert.equal(library.plans[1].selection.providerId, "api-test");
    assert.equal(library.plans[1].version, null);
    assert.equal(library.groups[0].defaultPromptId, oauthPrompt.id);
    assert.deepEqual(library.projectFallbacks[0].fallback.folders, ["Code review"]);

    await versions.click();
    await dialog.getByRole("button", { name: "Version 1", exact: true }).click();
    assert.match(await dialog.getByTestId("prompt-version-preview").innerText(), /Review item 60/);
    await page.setViewportSize({ width: 1080, height: 760 });
    await dialog.getByRole("button", { name: "Delete version 1" }).click();
    const confirmation = page.getByRole("alertdialog");
    await confirmation.getByText(/1 model binding/).waitFor();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    assert.equal(
      await readFile(libraryPath, "utf8")
        .then(JSON.parse)
        .then((value) => value.plans[0].version),
      1,
    );
    await dialog.getByRole("button", { name: "Delete version 1" }).click();
    await confirmation.getByRole("button", { name: "Delete version", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await dialog.getByRole("button", { name: "Delete version 2" }).isDisabled(), true);
    const versionDeleted = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.equal(versionDeleted.plans[0].version, null);
    assert.equal(
      versionDeleted.prompts.find((prompt) => prompt.id === oauthPrompt.id).versions.length,
      1,
    );
    await content.click();
    await dialog.getByRole("button", { name: "Delete prompt" }).click();
    await confirmation.getByRole("heading", { name: "Delete “Review new”?" }).waitFor();
    await confirmation.getByRole("button", { name: "Delete prompt" }).click();
    await page
      .getByRole("button", { name: "Review new", exact: true })
      .waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Edit group Code review" }).click();
    await dialog.getByRole("button", { name: "Delete group" }).click();
    await confirmation.getByRole("button", { name: "Delete group" }).click();
    await group.waitFor({ state: "hidden" });
    const removed = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.equal(
      removed.prompts.every((prompt) => prompt.archived),
      true,
    );
    assert.deepEqual(removed.plans, []);
    assert.deepEqual(removed.groups, []);
    assert.deepEqual(removed.projectFallbacks, []);
    assert.equal(
      await readFile(join(project, "AGENTS.md"), "utf8"),
      "Run tests before committing.",
    );
    const summary = page.locator("summary").filter({ hasText: "Recorded prompt" });
    await summary.hover();
    assert.equal(await summary.evaluate((element) => getComputedStyle(element).cursor), "pointer");
    await summary.click();
    await page.getByText("Review the changes.", { exact: true }).waitFor({ state: "visible" });
    assert.deepEqual(errors, []);
  },
);
