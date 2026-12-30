import { useEffect, useState } from "react";
import { toolCallRowSchema } from "@lcode/shared/lcode-protocol-v4";
import { ToolCallBlock } from "@/features/tool-calls/ToolCallBlocks.js";
import { toolCallRowToLegacyNode } from "@/features/conversation/timeline/toolCallRowAdapter.js";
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
const hotCreatedStorageKey = "skill-hot-created-fixture";
const readMode = () => skillUsageModeSchema.parse(localStorage.getItem(storageKey) ?? "auto");
const hasHotCreatedSkill = () => localStorage.getItem(hotCreatedStorageKey) === "true";

const watchListeners = new Map<string, Set<(event: { dirPath: string }) => void>>();
const watchedPaths: Array<{ id: string; path: string; recursive?: boolean }> = [];
let nextWatchId = 1;

const skill = (): SkillSummary => ({
  id: "glm:workspace:sample",
  name: "sample",
  description: "Fixture skill description",
  body: "Fixture skill body",
  path: "/fixture/repo/.lcode/skills/sample/SKILL.md",
  scope: "workspace",
  enabled: readMode() !== "disabled",
  mode: readMode(),
  securityReport: {
    findings: [{ kind: "program", level: "warn", file: "SKILL.md", text: "Fixture warning" }],
    warnCount: 1,
    noteCount: 0,
    kinds: ["program"],
    recommendedSkillMode: "manual",
  },
});
const hotCreatedSkill = (): SkillSummary => ({
  id: "glm:workspace:hot-created",
  name: "hot-created",
  description: "Hot created skill description",
  body: "Hot created skill body",
  path: "/fixture/repo/.lcode/skills/hot-created/SKILL.md",
  scope: "workspace",
  enabled: true,
  mode: "auto",
});
const listCurrentSkills = (): SkillSummary[] =>
  hasHotCreatedSkill() ? [hotCreatedSkill(), skill()] : [skill()];

Object.assign(window, {
  __skillHotReloadFixture: {
    getWatchedPaths: () => watchedPaths.map((entry) => ({ ...entry })),
    createSkillOnDiskAndEmitWatch: () => {
      localStorage.setItem(hotCreatedStorageKey, "true");
      for (const [id, listeners] of watchListeners.entries()) {
        const target = watchedPaths.find((item) => item.id === id);
        for (const listener of listeners) {
          listener({ dirPath: target?.path ?? workspacePath });
        }
      }
    },
  },
});

const services = {
  fileWatcherService: {
    watch: async ({ path, recursive }: { path: string; recursive?: boolean }) => {
      const id = `watch-${nextWatchId++}`;
      watchedPaths.push({ id, path, recursive });
      watchListeners.set(id, new Set());
      return { id };
    },
    unwatch: async ({ id }: { id: string }) => {
      watchListeners.delete(id);
      const index = watchedPaths.findIndex((item) => item.id === id);
      if (index >= 0) watchedPaths.splice(index, 1);
    },
    onDynamicChange: (id: string) => (listener: (event: { dirPath: string }) => void) => {
      watchListeners.get(id)?.add(listener);
      return {
        dispose: () => {
          watchListeners.get(id)?.delete(listener);
        },
      };
    },
  },
  skillsService: {
    list: async () => ({
      skills: listCurrentSkills(),
      capability: { userScopeAvailable: true },
      diagnostics: [],
      watchPaths: [
        hasHotCreatedSkill()
          ? { path: "/fixture/repo/.lcode/skills", recursive: true }
          : { path: "/fixture/repo", recursive: false },
      ],
    }),
    setMode: async ({ mode }: { mode: SkillUsageMode }) => {
      if (sessionStorage.getItem("fail-mode-write")) throw new Error("Fixture write failed");
      localStorage.setItem(storageKey, skillUsageModeSchema.parse(mode));
      dispatchEvent(new Event("fixture-mode-changed"));
    },
    resetModes: async () => {
      const changed = readMode() === "auto" ? 0 : 1;
      localStorage.removeItem(storageKey);
      dispatchEvent(new Event("fixture-mode-changed"));
      return { changed };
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
      skills: listCurrentSkills().filter((entry) => entry.mode !== "disabled"),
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

const searchRows = [
  { id: "looking", input: { query: "edit videos" }, status: "running" },
  {
    id: "found",
    input: { query: "edit videos" },
    status: "success",
    output: { text: "video-editor — Edit local videos" },
  },
  {
    id: "loaded",
    input: { skill: "video-editor" },
    status: "success",
    output: { text: "Instructions for editing" },
  },
].map(({ id, input, ...row }, index) =>
  toolCallRowSchema.parse({
    ...row,
    kind: "toolCall",
    rowId: index + 1,
    createdAt: 1,
    createdAtSeq: index + 1,
    turnId: "skills",
    toolName: "Skill",
    toolCallId: id,
    inputText: JSON.stringify(input),
  }),
);

function App() {
  const [, setRevision] = useState(0);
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
                policy: {
                  allowImplicitInvocation: entry.mode === "auto",
                  onDemand: entry.mode === "on-demand",
                },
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
                <Picker />
                {searchRows.map((row) => (
                  <section key={row.toolCallId} data-testid={"skill-" + row.toolCallId}>
                    <ToolCallBlock
                      toolCallNode={toolCallRowToLegacyNode(row)}
                      workspacePath={workspacePath}
                    />
                  </section>
                ))}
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
