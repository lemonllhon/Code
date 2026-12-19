import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor, ModelSelectionView } from "@lcode/services";
import type {
  LCodePermissionRequest,
  LCodeSavedWorkflowEntry,
  ModelSelection,
} from "@lcode/shared";
import type { WorkflowRunState } from "@lcode/shared/lcode-protocol-v4";
import { WorkflowPermissionBlock } from "@/features/workflow/components/WorkflowPermissionBlock.js";
import {
  WorkflowRunSettingsPopover,
  type WorkflowRunSettingsChange,
} from "@/features/workflow/timeline/WorkflowRunSettingsPopover.js";
import { SavedWorkflowLaunchDialog } from "@/features/settings/automations/saved-workflows/SavedWorkflowLaunchDialog.js";
import { Button } from "@/components/ui/button.js";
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

const permissionRequest = {
  requestId: "perm-role-routing",
  sessionId: "sess-1",
  toolCallId: "tc-1",
  kind: "CreateWorkflow",
  title: "CreateWorkflow",
  raw: {
    name: "Review Audit",
    orchestrationTaskId: "step-1",
    path: "/templates/review-diff.dwf.ts",
    args: { focus: "review only" },
    subagent_model: "fixture/fixture-model$high",
    subagent_selection: {
      providerId: "fixture",
      modelId: "fixture-model",
      options: { reasoningLevel: "high", speed: "priority" },
    },
    script: 'phase("Review");\nawait agent("Reviewer").ask("inspect");\nreturn "ok";',
  },
  display: {
    kind: "create_workflow",
    workflowName: "Review Audit",
    causalityGraph: {
      lanes: [
        {
          id: "actor#1",
          name: "Reviewer",
          profile: "code-reviewer",
          role: "review",
          readOnly: true,
          scriptModel: { providerId: "fixture", modelId: "fixture-model" },
        },
        {
          id: "actor#2",
          name: "Implementer",
          profile: "general-purpose",
          role: "implement",
        },
      ],
      steps: [
        {
          id: "ask#1~A",
          source: "ask#1",
          kind: "ask",
          label: "Inspect sources",
          lane: "actor#1",
          phase: "A",
        },
        {
          id: "ask#2~A",
          source: "ask#2",
          kind: "ask",
          label: "Apply fixes",
          lane: "actor#2",
          phase: "A",
        },
      ],
      participants: [
        { id: "reviewer-A", phase: "A", lane: "actor#1", steps: ["ask#1~A"] },
        { id: "implementer-A", phase: "A", lane: "actor#2", steps: ["ask#2~A"] },
      ],
      phases: [{ id: "A", name: "Review" }],
      phaseEdges: [],
      handoffs: [],
    },
  },
} as unknown as LCodePermissionRequest;

const sampleRun: WorkflowRunState = {
  runId: "run-1",
  toolCallId: "tc-1",
  status: "errored",
  resumable: false,
  maxConcurrency: 4,
  actorModelOverrides: [
    {
      siteId: "actor#1",
      selection: { providerId: "fixture", modelId: "fixture-model" },
    },
  ],
  actors: [
    { siteId: "actor#1", ordinal: 1, name: "reviewer", status: "completed" },
    { siteId: "actor#2", ordinal: 1, name: "implementer", status: "completed" },
  ],
  nodes: [],
};

const savedEntry: LCodeSavedWorkflowEntry = {
  name: "release-check",
  description: "Verify release gates",
  path: "/fixture/.lcode/workflows/release-check.dwf.ts",
  args: [
    {
      name: "targetBranch",
      type: "string",
      required: false,
      default: "main",
      description: "Target branch",
    },
  ],
};

const state = {
  modifiedInput: null as unknown,
  appliedSettings: [] as WorkflowRunSettingsChange[],
  launchedWorkflows: [] as Array<{
    args: Record<string, unknown>;
    subagentSelection?: ModelSelection;
  }>,
};
Object.assign(window, { __workflowRoutingFixture: state });

function FixtureApp() {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <div className="flex flex-wrap gap-2">
        <Button
          ref={anchorRef}
          data-testid="open-run-settings"
          onClick={() => setPopoverOpen((prev) => !prev)}
          type="button"
          variant="outline"
        >
          Open Run Settings
        </Button>
        <Button
          data-testid="open-saved-launch"
          onClick={() => setLaunchOpen(true)}
          type="button"
          variant="outline"
        >
          Open Saved Workflow Launch
        </Button>
      </div>

      <section className="rounded-xl border border-border p-4" data-testid="permission-surface">
        <WorkflowPermissionBlock
          onModifiedInputChange={(next) => {
            state.modifiedInput = next;
          }}
          request={permissionRequest}
          workspacePath="/fixture"
        />
      </section>

      <WorkflowRunSettingsPopover
        anchorRef={anchorRef}
        host={{
          workspacePath: "/fixture",
          sessionModel: { providerId: "fixture", modelId: "fixture-model" },
          apply: async (change) => {
            state.appliedSettings.push(change);
            return {
              commandId: "cmd-1",
              status: "accepted",
              result: {
                type: "amendWorkflowRunSettings",
                runId: "run-2",
                toolCallId: "tc-2",
              },
            };
          },
        }}
        onOpenChange={setPopoverOpen}
        open={popoverOpen}
        run={sampleRun}
      />

      <SavedWorkflowLaunchDialog
        entry={launchOpen ? savedEntry : null}
        onOpenChange={setLaunchOpen}
        onSubmit={(_entry, args, _target, subagentSelection) => {
          state.launchedWorkflows.push({
            args,
            ...(subagentSelection ? { subagentSelection } : {}),
          });
          setLaunchOpen(false);
        }}
        projectLabel="zcode-full"
        scope="project"
        workspacePath="/fixture"
      />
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
