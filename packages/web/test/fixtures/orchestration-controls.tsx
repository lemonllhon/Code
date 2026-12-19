import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ModelSelectionView } from "@lcode/services";
import { ConversationRowView } from "@/features/conversation/timeline/ConversationRowView.js";
import type { ConversationRowRenderContext } from "@/features/conversation/timeline/conversationRowContext.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { platform } from "./git-backup-platform.js";
import "@lcode/ui/styles.css";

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
  modelSelectionService: {
    getView: async () => view,
    onDidChange: () => ({ dispose() {} }),
  },
} as unknown as IServiceAccessor;
function FixtureApp() {
  const [record, setRecord] = useState("");
  const context: ConversationRowRenderContext = {
    workspacePath: "/fixture",
    modelSelectionView: view,
    theme: "light",
    sessionId: "test",
    expectingOrchestrationProposal: true,
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    onImportAssignments: (plan) => {
      setRecord(
        plan.stages
          .flat()
          .map((t) => t.id)
          .join(","),
      );
      return true;
    },
    onControlAssignment: async (payload) => {
      setRecord(JSON.stringify(payload));
      return true;
    },
  };
  return (
    <main className="p-4">
      <ConversationRowView
        hideAssistantActions
        context={context}
        row={{
          kind: "assistantText",
          rowId: 1,
          turnId: "t",
          createdAt: 1,
          createdAtSeq: 1,
          state: "complete",
          text:
            "```lcode-orchestration\n" +
            JSON.stringify({
              mode: "steps",
              stages: [
                [
                  {
                    id: "api",
                    kind: "agent",
                    task: "api",
                    retries: 2,
                    selection: { providerId: "fixture", modelId: "fixture-model" },
                    fallback: { providerId: "other", modelId: "backup" },
                  },
                ],
                [{ id: "review", kind: "main", task: "review" }],
              ],
            }) +
            "\n```",
        }}
      />
      {(["failed", "running"] as const).map((status) => (
        <ConversationRowView
          key={status}
          context={context}
          row={{
            kind: "subagent",
            rowId: status === "running" ? 3 : 2,
            turnId: "t",
            createdAt: 1,
            createdAtSeq: 1,
            childSessionId: "child",
            orchestration: { agentId: status, id: "api", attempt: "life" },
            status,
            subagentType: "backend",
            summaryText: "test",
          }}
        />
      ))}
      <output data-testid="record" className="break-all">
        {record}
      </output>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <LCodeIntlProvider initialLocale="zh-CN">
        <TooltipProvider>
          <TabStoreProvider>
            <FixtureApp />
          </TabStoreProvider>
        </TooltipProvider>
      </LCodeIntlProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
