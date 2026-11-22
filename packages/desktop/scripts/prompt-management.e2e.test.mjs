import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const source = (value) => JSON.stringify(resolve(desktopRoot, value).replaceAll("\\", "/"));

test(
  "two-level prompt directory edits groups, configures plans, and scrolls hover previews",
  {
    timeout: 90_000,
  },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "prompt-management-e2e-"));
    const project = join(directory, "project");
    const libraryPath = join(directory, "prompt-library.json");
    await mkdir(join(project, ".git"), { recursive: true });
    let electron;
    t.after(async () => {
      await electron?.close();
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
        import { useEffect, useState } from "react";
        import { createRoot } from "react-dom/client";
        import { LCodeIntlProvider } from ${source("../ui/src/i18n/IntlProvider.tsx")};
        import { PromptLibraryManager } from ${source("../ui/src/settings/PromptLibraryManager.tsx")};
        import { PromptRuleEditor } from ${source("../ui/src/settings/PromptRuleEditor.tsx")};
        function Fixture() {
          const [library, setLibrary] = useState();
          const [entry, setEntry] = useState(false);
          const service = window.promptFixture;
          useEffect(() => { void service.readPromptLibrary().then(setLibrary); }, [service]);
          const modelService = useState(() => ({
            onDidChange: () => ({ dispose() {} }),
            getView: async () => ({ revision: 1, providers: [
              { providerId: "oauth-test", providerName: "Demo", config: { access: { type: "oauth-account" } }, models: [{ modelId: "demo-model" }] },
              { providerId: "api-test", providerName: "Demo", config: {}, models: [{ modelId: "demo-model" }] },
            ] }),
          }))[0];
          return <LCodeIntlProvider initialLocale="en-US" resolvedLocale="en-US">
            <button onClick={() => setEntry(true)}>Prompt library</button>
            {entry && library ? <PromptLibraryManager library={library} project={${JSON.stringify(project)}}
              modelService={modelService} change={async (change) => {
                setLibrary(await service.changePromptLibrary({ expectedRevision: library.revision, change }));
              }} /> : <PromptRuleEditor service={service} directory={${JSON.stringify(project)}} />}
          </LCodeIntlProvider>;
        }
        createRoot(document.getElementById("root")).render(<Fixture />);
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
      '<!doctype html><style>[data-testid=prompt-hover-body]{max-height:10rem;overflow:auto}</style><div id="root"></div><script src="./renderer.js"></script>',
    );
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
        webPreferences: { preload: join(__dirname, "preload.cjs") } });
      await window.loadFile(join(__dirname, "index.html"));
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
    page.setDefaultTimeout(7_500);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.getByRole("textbox", { name: "AGENTS.md" }).fill("Run tests before committing.");
    await page.getByRole("button", { name: "Create instructions file" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).waitFor();
    assert.equal(
      await readFile(join(project, "AGENTS.md"), "utf8"),
      "Run tests before committing.",
    );
    await page.getByRole("button", { name: "Prompt library" }).click();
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
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Review");
    const originalBody = Array.from({ length: 60 }, (_, index) => `Review item ${index + 1}`).join(
      "\n",
    );
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill(originalBody);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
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
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Edit prompt Review" }).click();
    await dialog.getByRole("button", { name: "Add plan" }).click();
    const form = page
      .locator("form")
      .filter({ has: page.getByRole("textbox", { name: "Plan name" }) });
    await form.getByRole("textbox", { name: "Plan name" }).fill("OAuth review");
    await form
      .getByRole("combobox", { name: "Provider connection and model" })
      .selectOption({ label: "Demo · OAuth · demo-model" });
    await form.getByRole("combobox", { name: "View versions" }).selectOption("1");
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 1,
    );
    await page.getByRole("button", { name: "Add plan" }).click();
    const apiForm = form.filter({ has: page.getByRole("button", { name: "Cancel", exact: true }) });
    await apiForm.getByRole("textbox", { name: "Plan name" }).fill("API review");
    await apiForm
      .getByRole("combobox", { name: "Provider connection and model" })
      .selectOption({ label: "Demo · API · demo-model" });
    await apiForm.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 2,
    );
    await apiForm.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    const firstLibrary = JSON.parse(await readFile(libraryPath, "utf8"));
    await page
      .getByRole("combobox", { name: "Default project plan" })
      .selectOption(firstLibrary.plans[0].id);
    await page.waitForFunction(async () =>
      (await window.promptFixture.readPromptLibrary()).plans.some((plan) => plan.isDefault),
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
    await dialog
      .locator("form")
      .filter({ has: page.getByRole("textbox", { name: "Markdown content" }) })
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await page.getByRole("button", { name: "Edit prompt Review new" }).waitFor();
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.deepEqual(library.prompts[0].folders, ["Code review"]);
    assert.equal(library.prompts[0].versions.length, 2);
    assert.equal(library.plans[0].selection.providerId, "oauth-test");
    assert.equal(library.plans[0].version, 1);
    assert.equal(library.plans[0].isDefault, true);
    assert.equal(library.plans[1].selection.providerId, "api-test");
    assert.equal(library.plans[1].version, null);

    await page.getByRole("button", { name: "Edit prompt Review new" }).click();
    await dialog.getByRole("button", { name: "Delete prompt" }).click();
    await dialog.getByRole("button", { name: "Delete prompt" }).last().click();
    await page
      .getByRole("button", { name: "Review new", exact: true })
      .waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Edit group Code review" }).click();
    await dialog.getByRole("button", { name: "Delete group" }).click();
    await dialog.getByRole("button", { name: "Delete group" }).click();
    await group.waitFor({ state: "hidden" });
    const removed = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.equal(removed.prompts[0].archived, true);
    assert.deepEqual(removed.plans, []);
    assert.deepEqual(removed.groups, []);
    assert.deepEqual(errors, []);
  },
);
