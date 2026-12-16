import { useState } from "react";
import {
  legacyRoleRules,
  prepareModelPlanDraft,
  type AgentSummary,
  type ModelPlan,
  type RoleTeam,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { type Choice, type PlanProps, usePlanLabels } from "./PlanControls.js";
import { PlanDraftForm, validateDraft, type PlanDraftMode } from "./PlanDraftForm.js";

interface ProjectDraft {
  mode: PlanDraftMode;
  plan: Partial<ModelPlan>;
  expectedId?: string;
  expectedRevision?: number;
}

function uniqueName(label: string, plans: ModelPlan[]) {
  const names = new Set(plans.map((plan) => plan.name.toLowerCase()));
  const base = label.trim().slice(0, 72).trim();
  let name = base;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = base + " (" + n + ")";
  return name;
}

export function ProjectPlanConfig({
  label,
  workspacePath,
  workspaceIdentity,
  agents,
  plan,
  state,
  choices,
  teams,
  disabled,
  onChange,
}: PlanProps & {
  label: string;
  workspacePath: string;
  workspaceIdentity?: string;
  agents: AgentSummary[];
  plan?: ModelPlan;
  choices: Choice[];
  teams: RoleTeam[];
  disabled?: boolean;
}) {
  const t = usePlanLabels();
  const [draft, setDraft] = useState<ProjectDraft>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"conflict" | "error">();
  const { duplicate, invalid } = validateDraft(
    draft?.plan,
    state,
    choices,
    new Set(agents.map((agent) => agent.id)),
  );
  function open() {
    const shared = plan && Object.values(state.projects).filter((id) => id === plan.id).length > 1;
    const current = plan
      ? prepareModelPlanDraft(plan, agents)
      : { roleRules: legacyRoleRules(agents, state.inherit) };
    setFailure(undefined);
    setDraft({
      mode: !plan ? "create" : shared ? "copy" : "edit",
      expectedId: plan?.id,
      expectedRevision: plan?.revision ?? 0,
      plan:
        plan && !shared
          ? current
          : {
              ...current,
              id: undefined,
              revision: undefined,
              name: uniqueName(label, state.plans),
            },
    });
  }
  async function save() {
    const name = draft?.plan.name?.trim();
    if (!draft || !name || busy || duplicate || invalid) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await onChange({
        type: "save",
        plan: { ...draft.plan, name },
        bind: {
          workspacePath,
          workspaceIdentity,
          expectedId: draft.expectedId,
          expectedRevision: draft.expectedRevision,
        },
      });
      setDraft(undefined);
    } catch (error) {
      setFailure(String(error).includes("Model plan conflict") ? "conflict" : "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        type="button"
        size="lg"
        className="w-full sm:w-auto"
        data-testid="project-plan-configure"
        disabled={disabled || !agents.length}
        onClick={open}
      >
        {t("configure")}
      </Button>
      {draft && (
        <PlanDraftForm
          projectLabel={label}
          draft={draft.plan}
          draftMode={draft.mode}
          binding
          busy={busy}
          error={!!failure}
          conflict={failure === "conflict"}
          usage={0}
          duplicate={duplicate}
          invalid={invalid}
          choices={choices}
          agents={agents}
          teams={teams}
          onDraftChange={(plan) => setDraft({ ...draft, plan })}
          onSave={() => void save()}
          onCancel={() => setDraft(undefined)}
        />
      )}
    </>
  );
}
