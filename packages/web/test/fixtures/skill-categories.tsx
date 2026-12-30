import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ISkillsService } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { SkillsSection } from "@/features/settings/plugins-mcp/SkillsSection.js";
import { applyTheme } from "@/styles/useTheme.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { Input } from "@/components/ui/input.js";
import { platform } from "./git-backup-platform.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
const locale = params.has("english") ? "en-US" : "zh-CN";
if (params.has("english")) document.documentElement.dataset.lcodeBrowserThemeSurface = "true";
applyTheme(locale === "en-US" ? "zai-dark" : "kraft");
const host = window as unknown as {
  listSkills: ISkillsService["list"];
  setSkillMode: ISkillsService["setMode"];
  resetSkillModes: ISkillsService["resetModes"];
  setSkillScope: (scope: "user" | "workspace") => void;
  updateSkillCategories: NonNullable<ISkillsService["updateCategories"]>;
};
const services = {
  skillsService: {
    list: host.listSkills,
    setMode: host.setSkillMode,
    resetModes: host.resetSkillModes,
    updateCategories: host.updateSkillCategories,
  },
  pluginManagementService: {
    listPlugins: async () => ({
      plugins: (await host.listSkills({ workspacePath: "/fixture/repo" })).skills
        .filter((s) => s.scope === "plugin")
        .map((s) => ({ id: s.pluginId, name: s.pluginName, enabled: true, source: "official" })),
      diagnostics: [],
    }),
    getPluginsOverview: async () => ({
      marketplaces: [],
      availablePlugins: [],
      installedPlugins: [],
      restorableBuiltins: [],
      diagnostics: [],
    }),
  },
  lcodeSessionService: { closeSession: async () => {} },
} as unknown as IServiceAccessor;

function App({ scope }: { scope: "user" | "workspace" }) {
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState("");
  const [draft, setDraft] = useState("");
  return (
    <ServiceProvider services={services}>
      <PlatformProvider platform={platform}>
        <LCodeIntlProvider initialLocale={locale}>
          <TabStoreProvider>
            <TooltipProvider>
              <main className="mx-auto min-h-dvh w-full max-w-4xl min-w-0 space-y-4 bg-background p-3 text-ui-base text-foreground">
                <Input
                  data-testid="skill-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={locale === "zh-CN" ? "搜索技能…" : "Search skills…"}
                />
                <SkillsSection
                  workspacePath="/fixture/repo"
                  localProjectId="project-B"
                  scopeFilter={scope}
                  searchQuery={search}
                  onCreateTask={(req) => {
                    if (typeof req !== "object") return;
                    setDraft(req.initialPrompt ?? "");
                    setTarget(JSON.stringify([req.expectedWorkspaceKey, req.targetWorkspace]));
                  }}
                />
                <output data-testid="skill-ai-target" className="break-all">
                  {target}
                </output>
                <output className="break-all" data-testid="skill-ai-prompt">
                  {draft}
                </output>
              </main>
            </TooltipProvider>
          </TabStoreProvider>
        </LCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}
const root = createRoot(document.getElementById("root")!);
host.setSkillScope = (scope) => root.render(<App scope={scope} />);
host.setSkillScope(params.has("personal") ? "user" : "workspace");
