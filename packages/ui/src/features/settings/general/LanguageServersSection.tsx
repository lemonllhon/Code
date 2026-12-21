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
  type LspWorkspaceStatusesPhase,
} from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspDependencySettings } from "./LspDependencySettings.js";
import { LspMemberSettings } from "./LspMemberSettings.js";
import { LspProjectsOverview } from "./LspProjectsOverview.js";
import {
  isOptionalLspServer,
  LspServerTabPanel,
  type KnownLspServer,
  type LspAuthorizedRootsState,
} from "./LspServerTabPanel.js";

type LspSettingsTab = "builtIn" | "optional" | "projects" | "runtime";

/**
 * 读取不完整时可以确认已知的授权，只有覆盖全部登记根才能确认“全机无授权”。
 */
export function resolveLspAuthorizedRootsState({
  primaryWorkspacePath,
  snapshotTrusted,
  statuses,
  watchedPaths,
  livePhase,
}: {
  primaryWorkspacePath: string;
  snapshotTrusted?: boolean;
  statuses: ReadonlyMap<string, { trusted?: boolean }>;
  watchedPaths: readonly string[];
  livePhase: LspWorkspaceStatusesPhase;
}): LspAuthorizedRootsState {
  if (snapshotTrusted === true) return "authorized";
  if (livePhase !== "ready" || watchedPaths.length === 0) return "unknown";
  // 未知条目不能提前结束遍历，后续目录仍可能有确定的授权。
  let complete = true;
  for (const path of watchedPaths) {
    const trusted = path === primaryWorkspacePath ? snapshotTrusted : statuses.get(path)?.trusted;
    if (trusted) return "authorized";
    if (trusted === undefined) complete = false;
  }
  return complete ? "none" : "unknown";
}

/** 区分“确知无授权”“确知有授权”“无法确认”三种提示，避免错误阶段误报空状态。 */
export function LspAuthorizedRootsNotice({
  state,
  message,
  onManage,
}: {
  state: LspAuthorizedRootsState;
  message: (key: string) => string;
  onManage: () => void;
}) {
  if (state === "authorized") return null;
  if (state === "none") {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-ui-sm text-foreground-subtle">
        <span>{message("noAuthorizedRoots")}</span>
        <Button size="sm" variant="outline" data-testid="lsp-goto-projects" onClick={onManage}>
          {message("manageProjectAuth")}
        </Button>
      </div>
    );
  }
  return (
    <SettingsNotice tone="neutral" role="status" testId="lsp-auth-unknown-notice">
      {message("authorizationIncomplete")}
    </SettingsNotice>
  );
}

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
  // 将主目录与本机其余成员目录一并纳入动态状态订阅，确保后台依赖任务完成后主目录状态自动刷新。
  const watchedPaths = [
    ...new Set([
      workspacePath,
      ...members.filter((m) => !m.remote).map((m) => m.workspacePath),
      ...projectGroups.flatMap((group) =>
        group.members.filter((m) => !m.remote).map((m) => m.workspacePath),
      ),
    ]),
  ];
  const settings = useLspSettings(workspacePath, watchedPaths);
  const { snapshot, pending, change, refresh, result, reload, restore } = settings;
  const confirm = useConfirmDialog();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  // 内置与可选服务属于本机全局能力：任一已登记目录确知已授权即可使用。
  // 但“全机无授权”必须覆盖全部登记根且都确知，读取失败时只能给出中性提示。
  const authorizationState = resolveLspAuthorizedRootsState({
    primaryWorkspacePath: workspacePath,
    snapshotTrusted: snapshot?.trusted,
    statuses: settings.statuses,
    watchedPaths,
    livePhase: settings.livePhase,
  });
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
              snapshot.enabled &&
              authorizationState !== "authorized" &&
              effectiveTab !== "projects" ? (
                <LspAuthorizedRootsNotice
                  state={authorizationState}
                  message={message}
                  onManage={() => setActiveTab("projects")}
                />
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
                  authorizationState={authorizationState}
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
                  authorizationState={authorizationState}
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
              <LspDependencySettings settings={settings} />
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
