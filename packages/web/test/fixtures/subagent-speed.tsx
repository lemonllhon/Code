import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ModelSelectionView } from "@lcode/services";
import type { AgentSummary, ModelSelection } from "@lcode/shared";
import { SubagentSettings } from "@/features/settings/plugins-mcp/SubagentsSection.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const selection: ModelSelection = {
  providerId: "fixture",
  modelId: "fixture-model",
  options: { reasoningLevel: "high", speed: "priority" },
};
const agents = [
  {
    id: "built-in:general-purpose",
    name: "general-purpose",
    scope: "built-in",
    source: "built-in",
    readOnly: true,
    modelSelectionOverride: selection,
  },
  {
    id: "user:fixture-agent",
    name: "fixture-agent",
    scope: "user",
    source: "user",
    readOnly: false,
    path: "/fixture/agents/fixture-agent.md",
  },
].map((agent) => ({
  description: "Fixture profile",
  enabled: true,
  tools: ["Read"],
  systemPrompt: "Fixture instructions",
  modelSelection: selection,
  ...agent,
})) as AgentSummary[];
const roleOverrides: Record<string, ModelSelection | undefined> = {};
const fixture = { agents, roleOverrides, saves: [] as (ModelSelection | undefined)[] };
Object.assign(window, { __subagentSpeedFixture: fixture });
const view = {
  revision: 1,
  providers: [
    {
      providerId: "fixture",
      providerName: "Fixture",
      config: { api: { type: "openai-chat-completions" } },
      models: ["fixture-model", "second-model"].map((modelId) => ({
        modelId,
        config: {
          optionSpecs: {
            reasoningLevel: { values: ["low", "high"] },
            speed: { values: ["default", "priority"] },
          },
        },
      })),
    },
  ],
} as unknown as ModelSelectionView;
const services = {
  modelSelectionService: { getView: async () => view, onDidChange: () => ({ dispose() {} }) },
  subagentsService: {
    list: async () => ({
      roleTeams: [],
      modelPlans: { plans: [], projects: {}, inherit: {} },
      agents: structuredClone(agents),
      userAgents: structuredClone(agents.filter((agent) => agent.source === "user")),
      pluginAgents: [],
      workflowRoleModelOverrides: structuredClone(roleOverrides),
      diagnostics: [],
      capability: { userScopeAvailable: true, workspaceScopeAvailable: true },
    }),
    setBuiltInModelOverride: async ({ modelSelection }: { modelSelection?: ModelSelection }) => {
      agents[0]!.modelSelectionOverride = modelSelection;
      agents[0]!.modelSelection = modelSelection;
      fixture.saves.push(modelSelection);
    },
    setWorkflowRoleModelOverride: async ({
      role,
      modelSelection,
    }: {
      role: string;
      modelSelection?: ModelSelection;
    }) => {
      if (modelSelection) roleOverrides[role] = modelSelection;
      else delete roleOverrides[role];
      fixture.saves.push(modelSelection);
    },
    updateAgent: async ({ config }: { config: Partial<AgentSummary> }) => {
      Object.assign(agents[1]!, config);
      fixture.saves.push(config.modelSelection);
    },
  },
  pluginManagementService: {},
} as unknown as IServiceAccessor;
function SettingsFixture() {
  const [section, setSection] = useState<"subagents" | "modelPlans" | "modelProvider">("subagents");
  if (section === "modelProvider") return null;
  return <SubagentSettings section={section} navigate={setSection} />;
}

createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <LCodeIntlProvider>
        <TooltipProvider>
          <TabStoreProvider>
            <main className="m-3 max-w-5xl">
              <SettingsFixture />
            </main>
          </TabStoreProvider>
        </TooltipProvider>
      </LCodeIntlProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
