import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import { skillUsageModeSchema, type SkillSummary, type SkillUsageMode } from "@lcode/shared";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { SkillsSection } from "@/features/settings/plugins-mcp/SkillsSection.js";
import { useSkillsMentionProvider } from "@/features/composer/mentions/providers/skillsMentionProvider.js";
import { applyTheme } from "@/styles/useTheme.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { buildSkillsSection } from "../../../../apps/lcode-cli/packages/core/src/context/sections/skills.js";
import { platform } from "./git-backup-platform.js";
import "@/styles/index.css";

const locale = new URLSearchParams(location.search).has("english") ? "en-US" : "zh-CN";
applyTheme("zai-light");
const workspacePath = "/fixture/repo";
const storageKey = "skill-mode-fixture";
const readMode = () => skillUsageModeSchema.parse(localStorage.getItem(storageKey) ?? "auto");
const skill = (): SkillSummary => ({
  id: "glm:workspace:sample",
  name: "sample",
  description: "Fixture skill description",
  body: "Fixture skill body",
  path: "/fixture/repo/.lcode/skills/sample/SKILL.md",
  scope: "workspace",
  enabled: readMode() !== "disabled",
  mode: readMode(),
});
const services = {
  skillsService: {
    list: async () => ({
      skills: [skill()],
      capability: { userScopeAvailable: true },
      diagnostics: [],
    }),
    setMode: async ({ mode }: { mode: SkillUsageMode }) => {
      if (sessionStorage.getItem("fail-mode-write")) throw new Error("Fixture write failed");
      localStorage.setItem(storageKey, skillUsageModeSchema.parse(mode));
      dispatchEvent(new Event("fixture-mode-changed"));
    },
  },
  pluginManagementService: {
    listPlugins: async () => ({ plugins: [], diagnostics: [] }),
    getPluginsOverview: async () => ({
      marketplaces: [],
      availablePlugins: [],
      installedPlugins: [],
      restorableBuiltins: [],
      diagnostics: [],
    }),
  },
  lcodeSessionService: { closeSession: async () => {} },
  lcodeAgentService: {
    getSkillReferenceCatalog: async () => ({
      authority: "workspace",
      skills: readMode() === "disabled" ? [] : [skill()],
    }),
  },
} as unknown as IServiceAccessor;

function Picker() {
  const [reference, setReference] = useState("");
  const result = useSkillsMentionProvider(
    workspacePath,
    undefined,
    null,
    "glm",
    "",
    true,
    false,
    "Empty",
    "Skills",
  );
  return (
    <>
      <div data-testid="manual-picker">
        {result.items.map((item) => (
          <button key={item.id} onClick={() => setReference(item.markdown ?? "")}>
            {item.label}
          </button>
        ))}
      </div>
      <output data-testid="explicit-reference">{reference}</output>
    </>
  );
}

function App() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    addEventListener("fixture-mode-changed", refresh);
    return () => removeEventListener("fixture-mode-changed", refresh);
  }, []);
  const entry = skill();
  const defaultPrompt =
    buildSkillsSection({
      outcome: {
        diagnostics: [],
        totalDiscovered: entry.enabled ? 1 : 0,
        skills: entry.enabled
          ? [
              {
                name: entry.name,
                description: entry.description,
                path: entry.path,
                directory: "/fixture/repo/.lcode/skills/sample",
                rootPath: "/fixture/repo/.lcode/skills",
                scope: "project",
                source: "agents",
                safeToAutoLoad: true,
                frontmatterKeys: [],
                policy: { allowImplicitInvocation: entry.mode === "auto" },
              },
            ]
          : [],
      },
    })?.content ?? "";
  return (
    <ServiceProvider services={services}>
      <PlatformProvider platform={platform}>
        <LCodeIntlProvider initialLocale={locale}>
          <TabStoreProvider>
            <TooltipProvider>
              <main className="min-h-dvh min-w-0 space-y-3 bg-background p-3 text-ui-base text-foreground">
                <SkillsSection
                  workspacePath={workspacePath}
                  scopeFilter="workspace"
                  searchQuery=""
                />
                <Picker key={revision} />
                <output data-testid="stored-mode">{readMode()}</output>
                <pre data-testid="default-prompt" className="whitespace-pre-wrap break-all">
                  {defaultPrompt}
                </pre>
              </main>
            </TooltipProvider>
          </TabStoreProvider>
        </LCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
