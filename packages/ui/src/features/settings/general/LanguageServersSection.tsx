import { Download, FolderOpen, PackagePlus, RefreshCw, RotateCw, Trash2 } from "lucide-react";
import {
  lspManagedIdSchema,
  type LspManagedId,
  type LspOptionalId,
  type LspSettingsSnapshot,
} from "@lcode/shared";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLspSettings, useLspSettingsTarget } from "@/shared/hooks/useLspSettings.js";
import { useLspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspMemberSettings } from "./LspMemberSettings.js";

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
        />
      ) : (
        <p className="text-foreground-subtle">
          {intl.formatMessage({
            id: target === "remote" ? "settings.lsp.remote" : "settings.lsp.noTarget",
          })}
        </p>
      )}
    </div>
  );
}

function LocalLanguageServers({
  workspacePath,
  members,
}: {
  workspacePath: string;
  members: ReturnType<typeof useLspProjectMembers>;
}) {
  const { intl } = useLCodeIntl();
  const settings = useLspSettings(
    workspacePath,
    members
      .filter((member) => !member.remote && member.workspacePath !== workspacePath)
      .map((member) => member.workspacePath),
  );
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
        <p
          className="text-ui-sm text-foreground-subtle"
          role={result === "reloaded" ? "status" : "alert"}
        >
          {message(result)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {snapshot?.source === "automatic" ? (
          <h3 className="font-medium">{message("automatic")}</h3>
        ) : null}
        <Button variant="outline" size="sm" disabled={pending} onClick={refresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "common.refresh" })}
        </Button>
      </div>
      {!snapshot && pending ? (
        <p role="status">{intl.formatMessage({ id: "common.loading" })}</p>
      ) : snapshot?.source === "explicit" ? null : !snapshot?.servers ? (
        <p role="alert" className="text-foreground">
          {message(snapshot ? "unavailable" : "error")}
        </p>
      ) : snapshot.servers.length === 0 ? (
        <p className="text-foreground-subtle">{message("empty")}</p>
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
  if (!known.length) return <p role="alert">{message("unavailable")}</p>;
  return (
    <>
      {(["builtIn", "optional"] as const).map((group) => {
        const entries = known.filter(
          ({ id }) => (id === "jdtls" || id === "csharp-ls") === (group === "optional"),
        );
        if (!entries.length) return null;
        return (
          <section key={group} className="space-y-2">
            <h4 className="font-medium">{message(group)}</h4>
            <SettingsGroupCard>
              <ul className="divide-y divide-border" aria-label={message(group)}>
                {entries.map((server) => {
                  const { id, status, detail } = server;
                  const optional = id === "jdtls" || id === "csharp-ls";
                  // CLI 的 missing 也包含仅缺语言包的情况，不能把已检测到的 SDK 显示为缺失。
                  const missingPack =
                    optional && server.packInstalled === false && status === "missing";
                  return (
                    <li
                      key={id}
                      data-testid={`lsp-server-${id}`}
                      className="min-w-0 space-y-2 px-4 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-4">
                        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
                          <span className="font-medium">{languages[id]}</span>
                          <bdi className="font-mono text-ui-sm text-foreground-subtle">{id}</bdi>
                          <span className="text-ui-sm text-foreground-subtle md:ml-auto">
                            {message(missingPack ? "notInstalled" : status)}
                            {id === "dart" && status === "missing"
                              ? ` · ${message("missingDart")}`
                              : !optional && detail
                                ? ` · ${detail}`
                                : null}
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
                        <PackageControls id={id} server={server} settings={settings} />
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
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm text-foreground-subtle">
            <p role={failed ? "alert" : "status"}>
              {message("workspace")} · {message(`dependencies.${dependencyStatus}`)}
            </p>
            {failed ? (
              <Button variant="outline" size="sm" disabled={pending} onClick={retryDependencies}>
                <RotateCw aria-hidden="true" />
                {message("retryDependencies")}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}

const packages = {
  jdtls: {
    pack: "JDT LS 1.58.0",
    sdk: "JDK 21+",
    source: "Azul Zulu JDK 21.0.13.1",
    archive: "jdt-language-server-1.58.0-202604151538.tar.gz",
    license: "JDT-LICENSE",
  },
  "csharp-ls": {
    pack: "csharp-ls 0.28.0",
    sdk: ".NET 10 SDK",
    source: "Microsoft .NET SDK 10.0.405",
    archive: "csharp-ls.0.28.0.nupkg",
    license: "LICENSE",
  },
} satisfies Record<LspOptionalId, Record<string, string>>;

const icons = {
  install: Download,
  dependency: PackagePlus,
  update: RefreshCw,
  uninstall: Trash2,
  import: FolderOpen,
};

function PackageControls({
  id,
  server,
  settings,
}: {
  id: LspOptionalId;
  server: Server;
  settings: Settings;
}) {
  const { intl } = useLCodeIntl();
  const confirm = useConfirmDialog();
  const { pending, manage, result, operation } = settings;
  const { packInstalled, managed, sdkVersion } = server;
  const { pack, sdk, source, archive, license } = packages[id];
  const message = (key: string) =>
    intl.formatMessage({ id: `settings.lsp.${key}` }, { pack, source, archive, license });
  if (packInstalled === undefined)
    return <p className="text-ui-sm text-foreground-subtle">{message("unknownPackage")}</p>;
  const actions: (keyof typeof icons)[] = [];
  if (!packInstalled && !managed) actions.push("install");
  if (!sdkVersion) actions.push("dependency");
  if (managed) actions.push("update", "uninstall");
  if (!packInstalled || managed) actions.push("import");
  function run(action: keyof typeof icons) {
    manage(
      id,
      action,
      action === "uninstall"
        ? () =>
            confirm({
              title: message("uninstallTitle"),
              description: message("uninstallWarning"),
              confirmLabel: message("uninstall"),
              confirmVariant: "destructive",
              showKeyboardHints: false,
            })
        : undefined,
    );
  }
  return (
    <div className="min-w-0 space-y-2 text-ui-sm text-foreground-subtle">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>
          {pack}
          {packInstalled ? ` · ${message(managed ? "managed" : "external")}` : null}
        </span>
        <span>
          {sdk} · {sdkVersion || message("missingSdk")}
        </span>
      </div>
      {!sdkVersion ? <p>{message("dependencySource")}</p> : null}
      {actions.length ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => {
            const Icon = icons[action];
            const retry = !pending && operation?.id === id && operation.action === action;
            return (
              <TooltipButton
                key={action}
                hint={action === "import" ? message("offlineFiles") : undefined}
                size="sm"
                variant="outline"
                className="min-h-8 min-w-0 max-w-full rounded-lg whitespace-normal text-foreground"
                disabled={pending}
                onClick={() => run(action)}
              >
                <Icon aria-hidden="true" />
                {retry ? intl.formatMessage({ id: "common.retry" }) : message(action)}
              </TooltipButton>
            );
          })}
        </div>
      ) : null}
      {operation?.id === id ? (
        pending ? (
          <p role="status">{message("working")}</p>
        ) : result ? (
          <p role="alert" className="text-destructive">
            {message(operation.action)} · {message(result)}
          </p>
        ) : null
      ) : null}
    </div>
  );
}
