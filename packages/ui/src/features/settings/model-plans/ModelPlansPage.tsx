import { useEffect, useMemo, useState } from "react";
import type { AgentsListResult } from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { broadcastSubagentsChanged } from "@/features/settings/plugins-mcp/store/subagentsContextStore.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";

import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { projectSettingsSubagents } from "../plugins-mcp/subagentOptions.js";
import { useModelSelectionServiceView } from "../providers/hooks/useModelSelectionView.js";
import { usePlanLabels } from "./PlanControls.js";
import { PlanEditor, PlanReturnButton } from "./PlanEditor.js";
import { buildPlanChoicesFromView, collectLocalSubagentProjects } from "./planModelHelpers.js";
import type { HostPlanNavigation } from "./usePlanNavigation.js";

export function ModelPlansPage({ navigation }: { navigation: HostPlanNavigation }) {
  const { intl } = useLCodeIntl();
  const { subagentsService, modelSelectionService, broadcastService } = navigation.services;
  const { settings } = useSettings();
  const tabs = useTabStore((state) => state.tabs);
  const read = useModelSelectionServiceView(modelSelectionService);
  const [catalog, setCatalog] = useState<AgentsListResult>();
  const state = catalog?.modelPlans;
  const workspaceIdentity = navigation.identity;
  const workspacePath =
    navigation.remote?.workspacePath ?? (navigation.scopeKey === "user" ? "" : navigation.scopeKey);
  const mode = workspacePath ? "teamManagement" : "settingsUserOnly";
  const [failed, setFailed] = useState(false);
  const t = usePlanLabels();

  useEffect(() => {
    let active = true;
    void subagentsService
      .list({ workspacePath, workspaceIdentity, mode })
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
  }, [subagentsService, workspacePath, workspaceIdentity, mode, navigation.refreshVersion]);

  const projectLabels = useMemo(() => {
    if (navigation.remote)
      return new Map(navigation.remotes.map((tab) => [tab.workspaceIdentity!.trim(), tab.label]));
    const boundPaths = [
      ...Object.keys(state?.projects ?? {}),
      ...(workspacePath ? [workspacePath] : []),
    ];
    const projects = collectLocalSubagentProjects({
      workspaceTabs: tabs.filter(isWorkspaceTab),
      settings,
      boundPaths,
      defaultWorkspaceLabel: intl.formatMessage({
        id: "settings.subagents.projectPicker.defaultWorkspace",
      }),
    });
    return new Map(projects.map((project) => [project.key, project.label]));
  }, [navigation.remote, navigation.remotes, intl, settings, state?.projects, tabs, workspacePath]);

  const choices = useMemo(() => {
    if (read.state.status !== "ready") return [];
    return buildPlanChoicesFromView(
      read.state.view,
      intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
    );
  }, [intl, read.state]);

  if (failed || read.state.status === "error" || read.state.status === "unavailable") {
    return (
      <div className="space-y-4">
        <SettingsNotice
          tone="destructive"
          role="alert"
          action={<PlanReturnButton navigation={navigation} />}
        >
          {t("error")}
        </SettingsNotice>
      </div>
    );
  }

  if (!catalog || !state || read.state.status !== "ready") {
    return (
      <div className="space-y-4">
        <div className="flex justify-end">
          <PlanReturnButton navigation={navigation} />
        </div>
        <SettingsEmptyState role="status" description={t("loading")} />
      </div>
    );
  }

  return (
    <PlanEditor
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      navigation={navigation}
      state={state}
      choices={choices}
      agents={projectSettingsSubagents(catalog)}
      teams={catalog.roleTeams ?? []}
      projectLabels={projectLabels}
      onChange={async (action) => {
        await subagentsService.mutateModelPlan(action);
        const result = await subagentsService.list({ workspacePath, workspaceIdentity, mode });
        if (!result.modelPlans) throw new Error("Missing model plans");
        setCatalog(result);
        // 同步广播跨窗口刷新，避免其他窗口设置页保留旧方案或旧绑定。
        broadcastSubagentsChanged(broadcastService, workspaceIdentity);
      }}
    />
  );
}
