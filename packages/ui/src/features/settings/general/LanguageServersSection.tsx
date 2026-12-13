import { useState } from "react";
import { RefreshCw, RotateCw } from "lucide-react";
import { lspManagedIdSchema } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { TabsContent } from "@/components/ui/tabs.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import {
  SettingsSegmentedTabs,
  type SettingsSegmentedTabItem,
} from "@/features/settings/shell/SettingsSegmentedTabs.js";
import { StatusDot } from "@/features/settings/shell/StatusDot.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLspSettings, useLspSettingsTarget } from "@/shared/hooks/useLspSettings.js";
import {
  useAllLocalLspProjects,
  useLspProjectMembers,
  type LocalLspProjectGroup,
} from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspMemberSettings } from "./LspMemberSettings.js";
import { LspProjectsOverview } from "./LspProjectsOverview.js";
import {
  isOptionalLspServer,
  LspServerTabPanel,
  type KnownLspServer,
} from "./LspServerTabPanel.js";

type Settings = ReturnType<typeof useLspSettings>;
type LspSettingsTab = "builtIn" | "optional" | "projects" | "runtime";

export function LanguageServersSection({ isDesktop }: { isDesktop: boolean }) {
  const { intl } = useLCodeIntl();
  const target = useLspSettingsTarget(isDesktop);
  const local = target && target !== "remote" ? target : undefined;
  const members = useLspProjectMembers(local);
  const projectGroups = useAllLocalLspProjects(local);
  const primary =
    members.find((member) => !member.remote && member.workspacePath === local?.workspacePath) ??
    members.find((member) => !member.remote);
  return (
    <div data-testid="lsp-settings" className="min-w-0 text-ui-base [overflow-wrap:anywhere]">
      {local && primary ? (
        <LocalLanguageServers
          key={JSON.stringify([local.id, members])}
          workspacePath={primary.workspacePath}
          members={members}
          projectGroups={projectGroups}
        />
      ) : (
        <SettingsEmptyState
          description={intl.formatMessage({
            id: target === "remote" ? "settings.lsp.remote" : "settings.lsp.noTarget",
          })}
        />
      )}
    </div>
  );
}

function LocalLanguageServers({
  workspacePath,
  members,
  projectGroups,
}: {
  workspacePath: string;
  members: ReturnType<typeof useLspProjectMembers>;
  projectGroups: readonly LocalLspProjectGroup[];
}) {
  const { intl } = useLCodeIntl();
  const [activeTab, setActiveTab] = useState<LspSettingsTab>("builtIn");
  const extraPaths = [
    ...new Set([
      ...members
        .filter((m) => !m.remote && m.workspacePath !== workspacePath)
        .map((m) => m.workspacePath),
      ...projectGroups.flatMap((group) =>
        group.members
          .filter((m) => !m.remote && m.workspacePath !== workspacePath)
          .map((m) => m.workspacePath),
      ),
    ]),
  ];
  const settings = useLspSettings(workspacePath, extraPaths);
  const { snapshot, pending, change, refresh, result, reload, restore } = settings;
  const confirm = useConfirmDialog();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  // 修复：内置与可选服务属于本机全局能力；只要本机任一已登记项目目录已授权，
  // 关闭当前项目或其中某个子目录不应把仍对其他已授权目录生效的全局语言服务误标为「未授权」。
  const hasAuthorizedWorkspace = Boolean(
    snapshot &&
    (snapshot.trusted || [...settings.statuses.values()].some((entry) => entry.trusted === true)),
  );
  const knownServers: KnownLspServer[] = (snapshot?.servers ?? []).flatMap((server) => {
    const parsed = lspManagedIdSchema.safeParse(server.id);
    return parsed.success ? [{ ...server, id: parsed.data }] : [];
  });
  const builtInEntries = knownServers.filter(({ id }) => !isOptionalLspServer(id));
  const optionalEntries = knownServers.filter(({ id }) => isOptionalLspServer(id));
  const projectCount =
    projectGroups.length > 0 ? projectGroups.length : members.some((m) => !m.remote) ? 1 : 0;
  const automatic = snapshot?.source === "automatic";
  const effectiveTab: LspSettingsTab =
    snapshot?.source === "explicit" && (activeTab === "builtIn" || activeTab === "optional")
      ? "projects"
      : activeTab;
  const tabItems: SettingsSegmentedTabItem<LspSettingsTab>[] = [
    ...(automatic
      ? ([
          {
            value: "builtIn",
            label: message("tab.builtIn"),
            count: builtInEntries.length || undefined,
            testId: "lsp-tab-builtIn",
          },
          {
            value: "optional",
            label: message("tab.optional"),
            count: optionalEntries.length || undefined,
            testId: "lsp-tab-optional",
          },
        ] satisfies SettingsSegmentedTabItem<LspSettingsTab>[])
      : []),
    {
      value: "projects",
      label: message("tab.projects"),
      count: projectCount || undefined,
      testId: "lsp-tab-projects",
    },
    {
      value: "runtime",
      label:
        settings.dependencyStatus === "failed" ? (
          <span className="inline-flex items-center gap-1.5">
            <span>{message("tab.runtime")}</span>
            <StatusDot tone="amber" />
          </span>
        ) : (
          message("tab.runtime")
        ),
      testId: "lsp-tab-runtime",
    },
  ];
  return (
    <div className="space-y-4" aria-busy={pending}>
      {snapshot ? (
        <SettingsGroupCard>
          <SettingsRow
            label={message("enabled")}
            description={message("scope")}
            control={
              <Switch
                aria-label={message("enabled")}
                checked={snapshot.enabled}
                disabled={pending}
                onCheckedChange={(value) => change("enabled", value)}
              />
            }
            detail={
              snapshot.enabled && !hasAuthorizedWorkspace && effectiveTab !== "projects" ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-ui-sm text-foreground-subtle">
                  <span>{message("noAuthorizedRoots")}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="lsp-goto-projects"
                    onClick={() => setActiveTab("projects")}
                  >
                    {message("manageProjectAuth")}
                  </Button>
                </div>
              ) : null
            }
          />
          {snapshot.source === "explicit" ? (
            <SettingsRow
              label={message("explicit")}
              description={message("compatibility")}
              controlLayout="wide"
              control={
                snapshot.revision ? (
                  <Button
                    variant="outline"
                    disabled={pending}
                    className="max-w-full whitespace-normal"
                    onClick={() =>
                      restore(() =>
                        confirm({
                          title: message("restore"),
                          description: message("restoreWarning"),
                          confirmLabel: message("restore"),
                          confirmVariant: "destructive",
                          showKeyboardHints: false,
                        }),
                      )
                    }
                  >
                    {message("restore")}
                  </Button>
                ) : null
              }
            />
          ) : null}
        </SettingsGroupCard>
      ) : null}
      {result && !settings.operation ? (
        <SettingsNotice
          tone={result === "reloaded" ? "success" : "destructive"}
          role={result === "reloaded" ? "status" : "alert"}
        >
          {message(result)}
        </SettingsNotice>
      ) : null}
      {!snapshot ? (
        <>
          <div className="flex justify-end">
            <Button variant="outline" size="sm" disabled={pending} onClick={refresh}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "common.refresh" })}
            </Button>
          </div>
          {pending ? (
            <SettingsEmptyState
              role="status"
              description={intl.formatMessage({ id: "common.loading" })}
            />
          ) : (
            <SettingsNotice tone="destructive" role="alert">
              {message("error")}
            </SettingsNotice>
          )}
        </>
      ) : (
        <SettingsSegmentedTabs
          items={tabItems}
          value={effectiveTab}
          onValueChange={setActiveTab}
          variant="bar"
          ariaLabel={message("tabsAria")}
          className="min-w-0 gap-4"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            {automatic && (effectiveTab === "builtIn" || effectiveTab === "optional") ? (
              <h3 className="text-ui-base font-medium text-foreground">{message("automatic")}</h3>
            ) : (
              <span />
            )}
            <Button variant="outline" size="sm" disabled={pending} onClick={refresh}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "common.refresh" })}
            </Button>
          </div>
          {automatic ? (
            <>
              <TabsContent value="builtIn" className="min-w-0 space-y-2.5">
                <LspServerTabPanel
                  group="builtIn"
                  servers={snapshot.servers}
                  entries={builtInEntries}
                  knownCount={knownServers.length}
                  enabled={snapshot.enabled}
                  hasAuthorizedWorkspace={hasAuthorizedWorkspace}
                  settings={settings}
                />
              </TabsContent>
              <TabsContent value="optional" className="min-w-0 space-y-2.5">
                <LspServerTabPanel
                  group="optional"
                  servers={snapshot.servers}
                  entries={optionalEntries}
                  knownCount={knownServers.length}
                  enabled={snapshot.enabled}
                  hasAuthorizedWorkspace={hasAuthorizedWorkspace}
                  settings={settings}
                />
              </TabsContent>
            </>
          ) : null}
          <TabsContent value="projects" className="min-w-0 space-y-4">
            <SettingsGroupCard>
              <LspMemberSettings {...{ members, workspacePath, settings }} />
              <LspProjectsOverview
                projectGroups={projectGroups}
                primaryWorkspacePath={workspacePath}
                settings={settings}
              />
            </SettingsGroupCard>
          </TabsContent>
          <TabsContent value="runtime" className="min-w-0 space-y-4">
            <SettingsGroupCard>
              <DependencySettings settings={settings} />
              <SettingsRow
                label={message("reloadTitle")}
                description={message("reloadScope")}
                control={
                  <Button variant="outline" disabled={pending} onClick={reload}>
                    <RotateCw aria-hidden="true" />
                    {message("reload")}
                  </Button>
                }
              />
            </SettingsGroupCard>
          </TabsContent>
        </SettingsSegmentedTabs>
      )}
    </div>
  );
}

function DependencySettings({ settings }: { settings: Settings }) {
  const { intl } = useLCodeIntl();
  const confirm = useConfirmDialog();
  const {
    pending,
    snapshot,
    supportsAutoFetch,
    dependencyStatus,
    setAutoFetch,
    retryDependencies,
  } = settings;
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const failed = dependencyStatus === "failed";
  return (
    <SettingsRow
      label={message("autoFetchDependencies")}
      description={message(supportsAutoFetch ? "autoFetchScope" : "autoFetchUnsupported")}
      control={
        <Switch
          aria-label={message("autoFetchDependencies")}
          checked={snapshot?.autoFetchDependencies === true}
          disabled={pending || !supportsAutoFetch}
          onCheckedChange={(value) =>
            setAutoFetch(value, () =>
              confirm({
                title: message("autoFetchTitle"),
                description: message("autoFetchWarning"),
                confirmLabel: message("enableAutoFetch"),
                showKeyboardHints: false,
              }),
            )
          }
        />
      }
      detail={
        dependencyStatus ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
            <p
              role={failed ? "alert" : "status"}
              className={failed ? "text-destructive" : "text-foreground-subtle"}
            >
              {message("workspace")} · {message(`dependencies.${dependencyStatus}`)}
            </p>
            {failed ? (
              <Button variant="outline" size="sm" disabled={pending} onClick={retryDependencies}>
                <RotateCw className="size-3.5" aria-hidden="true" />
                {message("retryDependencies")}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
