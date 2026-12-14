import { Download, FolderOpen, PackagePlus, RefreshCw, Trash2 } from "lucide-react";
import type { LspOptionalId, LspSettingsSnapshot } from "@lcode/shared";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type Settings = ReturnType<typeof useLspSettings>;
type Server = NonNullable<LspSettingsSnapshot["servers"]>[number];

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
  dart: {
    pack: "Dart Language Server",
    sdk: "Dart / Flutter SDK",
    source: "Google Dart SDK 3.14.3",
    archive: "dartsdk-<platform>-<arch>-release.zip",
    license: "LICENSE",
  },
} satisfies Record<LspOptionalId, Record<string, string>>;

const icons = {
  install: Download,
  dependency: PackagePlus,
  update: RefreshCw,
  uninstall: Trash2,
  uninstallDependency: Trash2,
  import: FolderOpen,
};

export function LspPackageControls({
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
  const { packInstalled, managed, managedSdk, sdkVersion, sdkSource } = server;
  const { pack, sdk, source, archive, license } = packages[id];
  const message = (key: string) =>
    intl.formatMessage({ id: `settings.lsp.${key}` }, { pack, sdk, source, archive, license });
  if (packInstalled === undefined)
    return <p className="text-ui-sm text-foreground-subtle">{message("unknownPackage")}</p>;
  const singleSdkPack = id === "dart";
  // 根因：系统 Dart SDK 与托管副本共存时仅按 managed 判断会误将系统 SDK 显示为托管。
  // 修复依据：优先采信 CLI 上报的 sdkSource ("system" | "managed")，保留卸载冗余托管副本的入口与提示。
  const reusingSystemSdk = singleSdkPack
    ? Boolean(packInstalled && (sdkSource ? sdkSource === "system" : !managed))
    : Boolean(sdkVersion && (sdkSource ? sdkSource === "system" : !managedSdk));
  const actions: (keyof typeof icons)[] = [];
  if (!packInstalled && !managed) actions.push("install");
  if (!sdkVersion && !singleSdkPack) actions.push("dependency");
  if (managed) actions.push("update", "uninstall");
  if (managedSdk && !singleSdkPack) actions.push("uninstallDependency");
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
        : action === "uninstallDependency"
          ? () =>
              confirm({
                title: message("uninstallDependencyTitle"),
                description: message("uninstallDependencyWarning"),
                confirmLabel: message("uninstallDependency"),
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
          {packInstalled
            ? ` · ${message(
                singleSdkPack
                  ? reusingSystemSdk
                    ? "systemSdk"
                    : managed
                      ? "managed"
                      : "external"
                  : managed
                    ? "managed"
                    : "external",
              )}`
            : null}
        </span>
        <span>
          {sdk} ·{" "}
          {sdkVersion ||
            (singleSdkPack && packInstalled ? message("available") : message("missingSdk"))}
          {!singleSdkPack && sdkVersion
            ? ` · ${message(reusingSystemSdk ? "systemSdk" : "managedSdkLabel")}`
            : singleSdkPack && packInstalled && !reusingSystemSdk && managed
              ? ` · ${message("managedSdkLabel")}`
              : null}
        </span>
      </div>
      {!sdkVersion && !(singleSdkPack && packInstalled) ? (
        <p>{message("dependencySource")}</p>
      ) : reusingSystemSdk && (singleSdkPack ? managed : managedSdk) ? (
        <p>{message("redundantManagedSdkHint")}</p>
      ) : null}
      {actions.length ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => {
            const Icon = icons[action];
            const retry = !pending && operation?.id === id && operation.action === action;
            return (
              <TooltipButton
                key={action}
                hint={
                  action === "import"
                    ? message(singleSdkPack ? "offlineArchiveOnly" : "offlineFiles")
                    : undefined
                }
                size="sm"
                variant="outline"
                className="min-h-8 min-w-0 max-w-full rounded-lg whitespace-normal text-foreground"
                disabled={pending}
                onClick={() => run(action)}
              >
                <Icon className="size-3.5" aria-hidden="true" />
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
          <SettingsNotice tone="destructive" surface="inset" role="alert">
            {message(operation.action)} · {message(result)}
          </SettingsNotice>
        ) : null
      ) : null}
    </div>
  );
}
