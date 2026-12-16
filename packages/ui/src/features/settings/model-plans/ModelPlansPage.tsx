import { useMemo, type ComponentProps } from "react";
import type { ModelPlanState } from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";

import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { usePlanLabels } from "./PlanControls.js";
import { PlanEditor, PlanReturnButton } from "./PlanEditor.js";
import { collectLocalSubagentProjects } from "./planModelHelpers.js";
import type { HostPlanNavigation } from "./usePlanNavigation.js";

type ModelPlansPageProps = Pick<
  ComponentProps<typeof PlanEditor>,
  "agents" | "teams" | "choices" | "onChange"
> & {
  navigation: HostPlanNavigation;
  workspacePath: string;
  state?: ModelPlanState;
  failed: boolean;
  loading: boolean;
};

export function ModelPlansPage({
  navigation,
  workspacePath,
  state,
  failed,
  loading,
  ...editorProps
}: ModelPlansPageProps) {
  const { intl } = useLCodeIntl();
  const { settings } = useSettings();
  const tabs = useTabStore((state) => state.tabs);
  const t = usePlanLabels();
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

  if (failed) {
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

  if (loading || !state) {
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
      workspaceIdentity={navigation.identity}
      navigation={navigation}
      state={state}
      projectLabels={projectLabels}
      {...editorProps}
    />
  );
}
