import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ModelSelectionView } from "@lcode/services";
import type {
  AgentSummary,
  ModelPlanMutation,
  ModelPlanState,
  ModelSelection,
} from "@lcode/shared";
import { defaultRoleTeams } from "@lcode/shared/specialist-role-presets";
import { SubagentSettings } from "@/features/settings/plugins-mcp/SubagentsSection.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TabStoreProvider, useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

const params = new URLSearchParams(window.location.search);
const withProjects = params.has("withProjects");
const english = params.has("english");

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
const modelPlansState: ModelPlanState = withProjects
  ? {
      plans: [
        {
          id: "plan-hq",
          name: "High Quality",
          defaultModel: selection,
        },
      ],
      projects: { "/fixture/closed-beta": "plan-hq", "/fixture/zebra-app": "plan-hq" },
      inherit: {},
    }
  : { plans: [], projects: {}, inherit: {} };
const projectRoleTeams: Record<string, string[]> = withProjects
  ? { "/fixture/closed-beta": ["frontend"] }
  : {};
const projectExtraRoles: Record<string, string[]> = {};
const roleTeams = withProjects ? defaultRoleTeams() : [];
const projectExclusiveRoles: Record<string, string[]> = {};
if (withProjects) {
  agents[1]!.isolated = true;
  agents.push({
    ...agents[1]!,
    name: "private-agent",
    id: "user:private-agent",
    path: "/fixture/agents/private-agent.md",
  });
  roleTeams.push({ id: "private", name: "Private", exclusive: true, roles: ["private-agent"] });
}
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
    list: async ({ workspacePath = "" }: { workspacePath?: string } = {}) => {
      if (withProjects) {
        // 模拟真实 IPC 异步往返延迟，确保测试可捕获项目切换期间的卸载/闪烁回归。
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return {
        roleTeams: structuredClone(roleTeams),
        projectExclusiveRoles: structuredClone(projectExclusiveRoles),
        projectExtraRoles: structuredClone(projectExtraRoles),
        projectRoleTeams: structuredClone(projectRoleTeams),
        selectedTeamIds: structuredClone(projectRoleTeams[workspacePath] ?? []),
        modelPlans: structuredClone(modelPlansState),
        agents: structuredClone(agents),
        userAgents: structuredClone(agents.filter((agent) => agent.source === "user")),
        pluginAgents: [],
        workflowRoleModelOverrides: structuredClone(roleOverrides),
        diagnostics: [],
        capability: { userScopeAvailable: true, workspaceScopeAvailable: true },
      };
    },
    mutateModelPlan: async (action: ModelPlanMutation) => {
      if (action.type === "save") {
        const saved = { ...action.plan, id: action.plan.id ?? "generated" };
        modelPlansState.plans = [
          ...modelPlansState.plans.filter((plan) => plan.id !== saved.id),
          saved,
        ];
        if (action.bind) modelPlansState.projects[action.bind.workspacePath] = saved.id;
      }
      if (action.type === "project") {
        if (action.id) modelPlansState.projects[action.workspacePath] = action.id;
        else delete modelPlansState.projects[action.workspacePath];
      }
      if (action.type === "inherit") {
        if (action.enabled) {
          modelPlansState.inherit[action.agentId] = { reasoningLevel: action.reasoningLevel };
        } else {
          delete modelPlansState.inherit[action.agentId];
        }
      }
    },
    mutateRoleTeam: async (action: import("@lcode/shared").RoleTeamMutation) => {
      if (action.type === "save")
        roleTeams.push({
          id: "new",
          name: action.name,
          roles: action.roles,
          exclusive: action.exclusive,
        });
      if (action.type === "individual") projectExtraRoles[action.workspacePath] = action.roles;
      if (action.type === "exclusive") projectExclusiveRoles[action.workspacePath] = action.roles;
      if (action.type === "select") {
        projectRoleTeams[action.workspacePath] = action.teamIds;
        if (action.extraRoles) projectExtraRoles[action.workspacePath] = action.extraRoles;
      }
    },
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
  const addTab = useTabStore((state) => state.addTab);
  useEffect(() => {
    if (withProjects) {
      addTab("/fixture/zebra-app");
      addTab("/fixture/alpha-app");
      addTab("/fixture/.lcode/workspaces/default", { workspacePurpose: "conversation" });
    }
  }, [addTab]);
  return <SubagentSettings activeWorkspacePath={withProjects ? "/fixture/alpha-app" : undefined} />;
}

createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <LCodeIntlProvider initialLocale={english ? "en-US" : "zh-CN"}>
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
