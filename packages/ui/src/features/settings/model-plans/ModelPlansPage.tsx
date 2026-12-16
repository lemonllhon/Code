import { useEffect, useState } from "react";
import { completeNewModelSelection } from "@lcode/provider";
import type { AgentsListResult } from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useModelSelectionServiceView } from "../providers/hooks/useModelSelectionView.js";
import type { PlanNavigation } from "./usePlanNavigation.js";
import { projectSettingsSubagents } from "../plugins-mcp/subagentOptions.js";
import { usePlanLabels } from "./PlanControls.js";
import { PlanEditor, PlanReturnButton } from "./PlanEditor.js";

export function ModelPlansPage({ navigation }: { navigation: PlanNavigation }) {
  const { subagentsService, modelSelectionService } = useBaseWorkspaceServices();
  const read = useModelSelectionServiceView(modelSelectionService);
  const [catalog, setCatalog] = useState<AgentsListResult>();
  const state = catalog?.modelPlans;
  const workspacePath = navigation.scopeKey === "user" ? "" : navigation.scopeKey;
  const mode = workspacePath ? "teamManagement" : "settingsUserOnly";
  const [failed, setFailed] = useState(false);
  const t = usePlanLabels();
  useEffect(() => {
    let active = true;
    void subagentsService
      .list({ workspacePath, mode })
      .then((result) => {
        if (active) {
          setCatalog(result);
          setFailed(!result.modelPlans);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [subagentsService, workspacePath, mode]);
  if (failed || read.state.status === "error" || read.state.status === "unavailable")
    return (
      <div>
        <PlanReturnButton navigation={navigation} />
        <p role="alert">{t("error")}</p>
      </div>
    );
  if (!catalog || !state || read.state.status !== "ready")
    return (
      <div>
        <PlanReturnButton navigation={navigation} />
        <p>{t("loading")}</p>
      </div>
    );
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
      navigation={navigation}
      state={state}
      choices={choices}
      agents={projectSettingsSubagents(catalog)}
      teams={catalog.roleTeams ?? []}
      onChange={async (action) => {
        await subagentsService.mutateModelPlan(action);
        const result = await subagentsService.list({ workspacePath, mode });
        if (!result.modelPlans) throw new Error("Missing model plans");
        setCatalog(result);
      }}
    />
  );
}
