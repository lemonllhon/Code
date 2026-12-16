import { useEffect, useState } from "react";
import { completeNewModelSelection } from "@lcode/provider";
import type { ModelPlanState } from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useModelSelectionServiceView } from "../providers/hooks/useModelSelectionView.js";
import { PlanEditor, usePlanLabels } from "./PlanEditor.js";

export function ModelPlansPage() {
  const { subagentsService, modelSelectionService } = useBaseWorkspaceServices();
  const read = useModelSelectionServiceView(modelSelectionService);
  const [state, setState] = useState<ModelPlanState>();
  const [failed, setFailed] = useState(false);
  const t = usePlanLabels();
  useEffect(() => {
    let active = true;
    void subagentsService
      .list({ workspacePath: "", mode: "settingsUserOnly" })
      .then((result) => {
        if (active) {
          setState(result.modelPlans);
          setFailed(!result.modelPlans);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [subagentsService]);
  if (failed || read.state.status === "error" || read.state.status === "unavailable")
    return <p role="alert">{t("error")}</p>;
  if (!state || read.state.status !== "ready") return <p>{t("loading")}</p>;
  const view = read.state.view;
  const choices = view.providers.flatMap((provider) =>
    provider.models.flatMap((model) => {
      const selection = completeNewModelSelection(view, {
        providerId: provider.providerId,
        modelId: model.modelId,
      });
      const specs = model.config.optionSpecs;
      return selection
        ? [
            {
              selection,
              label: `${provider.providerName} / ${model.modelId}`,
              reasoningLevel: specs.reasoningLevel.values,
              speed: specs.speed?.values ?? [],
            },
          ]
        : [];
    }),
  );
  return (
    <PlanEditor
      state={state}
      choices={choices}
      onChange={async (action) => {
        await subagentsService.mutateModelPlan(action);
        const result = await subagentsService.list({ workspacePath: "", mode: "settingsUserOnly" });
        if (!result.modelPlans) throw new Error("Missing model plans");
        setState(result.modelPlans);
      }}
    />
  );
}
