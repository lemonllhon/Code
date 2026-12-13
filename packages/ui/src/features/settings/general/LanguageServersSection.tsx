import { RefreshCw, RotateCw } from "lucide-react";
import { lspManagedIdSchema, type LspManagedId, type LspSettingsSnapshot } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLspSettings, useLspSettingsTarget } from "@/shared/hooks/useLspSettings.js";
import {
  useAllLocalLspProjects,
  useLspProjectMembers,
  type LocalLspProjectGroup,
} from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspMemberSettings } from "./LspMemberSettings.js";
import { LspPackageControls } from "./LspPackageControls.js";
import { LspProjectsOverview } from "./LspProjectsOverview.js";

type Settings = ReturnType<typeof useLspSettings>;
type Server = NonNullable<LspSettingsSnapshot["servers"]>[number];
const languages: Record<LspManagedId, string> = {
  typescript: "TypeScript / JavaScript",
  basedpyright: "Python",
  vue: "Vue",
  phpantom: "PHP",
  gopls: "Go",
  "rust-analyzer": "Rust",
  clangd: "C / C++",
  dart: "Dart / Flutter",
  jdtls: "Java",
  "csharp-ls": "C#",
};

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
  const extraPaths = [
    ...new Set([
      ...members
        .filter((m) => !m.remote && m.workspacePath !== workspacePath)
        .map((m) => m.workspacePath),
      ...(projectGroups.length > 1
        ? projectGroups.flatMap((group) =>
            group.members
              .filter((m) => !m.remote && m.workspacePath !== workspacePath)
              .map((m) => m.workspacePath),
          )
        : []),
    ]),
  ];
  const settings = useLspSettings(workspacePath, extraPaths);
  const { snapshot, pending, change, refresh, result, reload, restore } = settings;
  const confirm = useConfirmDialog();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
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
          />
          <DependencySettings settings={settings} />
          <LspMemberSettings {...{ members, workspacePath, settings }} />
          <LspProjectsOverview
            projectGroups={projectGroups}
            primaryWorkspacePath={workspacePath}
            settings={settings}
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
      ) : null}
      {result && !settings.operation ? (
        <SettingsNotice
          tone={result === "reloaded" ? "success" : "destructive"}
          role={result === "reloaded" ? "status" : "alert"}
        >
          {message(result)}
        </SettingsNotice>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {snapshot?.source === "automatic" ? (
          <h3 className="text-ui-base font-medium text-foreground">{message("automatic")}</h3>
        ) : (
          <span />
        )}
        <Button variant="outline" size="sm" disabled={pending} onClick={refresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "common.refresh" })}
        </Button>
      </div>
      {!snapshot && pending ? (
        <SettingsEmptyState
          role="status"
          description={intl.formatMessage({ id: "common.loading" })}
        />
      ) : snapshot?.source === "explicit" ? null : !snapshot?.servers ? (
        <SettingsNotice tone="destructive" role="alert">
          {message(snapshot ? "unavailable" : "error")}
        </SettingsNotice>
      ) : snapshot.servers.length === 0 ? (
        <SettingsEmptyState description={message("empty")} />
      ) : (
        <ServerGroups servers={snapshot.servers} settings={settings} />
      )}
    </div>
  );
}

function ServerGroups({ servers, settings }: { servers: Server[]; settings: Settings }) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const known = servers.flatMap((server) => {
    const id = lspManagedIdSchema.safeParse(server.id);
    return id.success ? [{ ...server, id: id.data }] : [];
  });
  if (!known.length) {
    return (
      <SettingsNotice tone="destructive" role="alert">
        {message("unavailable")}
      </SettingsNotice>
    );
  }
  return (
    <>
      {(["builtIn", "optional"] as const).map((group) => {
        const entries = known.filter(
          ({ id }) => (id === "jdtls" || id === "csharp-ls") === (group === "optional"),
        );
        if (!entries.length) return null;
        return (
          <section key={group} className="space-y-2.5">
            <h4 className="flex items-center gap-2 text-ui-base font-medium text-foreground">
              <span>{message(group)}</span>
              <span className="inline-flex rounded-md border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle">
                {entries.length}
              </span>
            </h4>
            <SettingsGroupCard>
              <ul className="divide-y divide-border/70" aria-label={message(group)}>
                {entries.map((server) => {
                  const { id, status, detail } = server;
                  const optional = id === "jdtls" || id === "csharp-ls";
                  // CLI 的 missing 也包含仅缺语言包的情况，不能把已检测到的 SDK 显示为缺失。
                  const missingPack =
                    optional && server.packInstalled === false && status === "missing";
                  const tone: StatusDotTone =
                    status === "available"
                      ? "green"
                      : status === "missing" || missingPack
                        ? "amber"
                        : "muted";
                  return (
                    <li
                      key={id}
                      data-testid={`lsp-server-${id}`}
                      className="min-w-0 space-y-2 px-4 py-3"
                    >
                      <div className="flex min-w-0 items-center gap-4">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-medium text-foreground">{languages[id]}</span>
                          <bdi className="font-mono text-ui-sm text-foreground-subtle">{id}</bdi>
                          <span className="inline-flex items-center gap-1.5 text-ui-sm text-foreground-subtle md:ml-auto">
                            <StatusDot tone={tone} />
                            <span>
                              {message(missingPack ? "notInstalled" : status)}
                              {id === "dart" && status === "missing"
                                ? ` · ${message("missingDart")}`
                                : !optional && detail
                                  ? ` · ${detail}`
                                  : null}
                            </span>
                          </span>
                        </div>
                        <Switch
                          aria-label={languages[id]}
                          checked={!server.switchedOff}
                          disabled={settings.pending}
                          onCheckedChange={(value) => settings.setServer(id, value)}
                        />
                      </div>
                      {optional ? (
                        <LspPackageControls id={id} server={server} settings={settings} />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </SettingsGroupCard>
          </section>
        );
      })}
      <p className="text-ui-sm text-foreground-subtle">{message("summary")}</p>
    </>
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
