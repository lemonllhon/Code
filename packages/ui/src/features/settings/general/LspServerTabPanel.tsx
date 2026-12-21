import { RotateCw } from "lucide-react";
import {
  lspOptionalIdSchema,
  type LspManagedId,
  type LspOptionalId,
  type LspSettingsSnapshot,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsGroupCard } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { StatusDot, type StatusDotTone } from "@/features/settings/shell/StatusDot.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspPackageControls } from "./LspPackageControls.js";

type Settings = ReturnType<typeof useLspSettings>;
type Server = NonNullable<LspSettingsSnapshot["servers"]>[number];
export type KnownLspServer = Omit<Server, "id"> & { id: LspManagedId };
export type LspAuthorizedRootsState = "authorized" | "none" | "unknown";

const availability = {
  authorized: "available",
  none: "untrusted",
  unknown: "unknownTrust",
} as const;

const languages: Record<LspManagedId, string> = {
  typescript: "TypeScript / JavaScript",
  react: "React (JSX / TSX)",
  basedpyright: "Python",
  vue: "Vue",
  yaml: "YAML",
  xml: "XML / Maven POM",
  json: "JSON / JSONC",
  css: "CSS / SCSS / Less",
  toml: "TOML / Cargo",
  tailwind: "Tailwind CSS",
  markdown: "Markdown",
  bash: "Bash / sh",
  phpantom: "PHP",
  gopls: "Go",
  "rust-analyzer": "Rust",
  clangd: "C / C++",
  dart: "Dart / Flutter",
  jdtls: "Java",
  "csharp-ls": "C#",
};

export const isOptionalLspServer = (id: LspManagedId): id is LspOptionalId =>
  (lspOptionalIdSchema.options as readonly string[]).includes(id);

export function LspServerTabPanel({
  group,
  servers,
  entries,
  knownCount,
  enabled,
  authorizationState,
  settings,
}: {
  group: "builtIn" | "optional";
  servers: LspSettingsSnapshot["servers"];
  entries: readonly KnownLspServer[];
  knownCount: number;
  enabled: boolean;
  authorizationState: LspAuthorizedRootsState;
  settings: Settings;
}) {
  const { intl } = useLCodeIntl();
  const confirm = useConfirmDialog();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const {
    snapshot,
    dependencyStatus,
    pending,
    supportsAutoFetch,
    setAutoFetch,
    retryDependencies,
  } = settings;
  const mavenMissing =
    snapshot?.mavenDependenciesMissing === true &&
    dependencyStatus !== "checking" &&
    dependencyStatus !== "fetching" &&
    dependencyStatus !== "ready";
  if (!servers) {
    return (
      <SettingsNotice tone="destructive" role="alert">
        {message("unavailable")}
      </SettingsNotice>
    );
  }
  if (servers.length === 0) return <SettingsEmptyState description={message("empty")} />;
  if (knownCount === 0) {
    return (
      <SettingsNotice tone="destructive" role="alert">
        {message("unavailable")}
      </SettingsNotice>
    );
  }
  if (!entries.length) return <SettingsEmptyState description={message("empty")} />;
  return (
    <>
      <SettingsGroupCard>
        <ul className="divide-y divide-border/70" aria-label={message(group)}>
          {entries.map((server) => {
            const { id, detail } = server;
            const optional = isOptionalLspServer(id);
            // 服务探测依赖主目录，授权结论则覆盖本机所有目录。读取不全时保留未知状态。
            const status =
              (server.status === "untrusted" || server.status === "available") &&
              enabled &&
              !server.switchedOff
                ? availability[authorizationState]
                : server.status;
            // CLI 的 missing 也包含仅缺语言包的情况，不能把已检测到的 SDK 显示为缺失。
            const missingPack = optional && server.packInstalled === false && status === "missing";
            const tone: StatusDotTone =
              status === "available"
                ? "green"
                : status === "missing" || missingPack
                  ? "amber"
                  : "muted";
            return (
              <li key={id} data-testid={`lsp-server-${id}`} className="min-w-0 space-y-2 px-4 py-3">
                <div className="flex min-w-0 items-center gap-4">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-foreground">{languages[id]}</span>
                    <bdi className="font-mono text-ui-sm text-foreground-subtle">{id}</bdi>
                    <span className="inline-flex items-center gap-1.5 text-ui-sm text-foreground-subtle md:ml-auto">
                      <StatusDot tone={tone} />
                      <span>
                        {message(missingPack ? "notInstalled" : status)}
                        {!optional && detail ? ` · ${detail}` : null}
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
                {id === "jdtls" &&
                snapshot?.mavenStatus &&
                !server.switchedOff &&
                status === "available" ? (
                  <p
                    data-testid="lsp-maven-observability"
                    className="min-w-0 break-all text-ui-sm text-foreground-subtle"
                  >
                    {[
                      message(`mavenMode.${snapshot.mavenStatus.mode}`),
                      snapshot.mavenStatus.localRepository
                        ? intl.formatMessage(
                            { id: "settings.lsp.mavenRepoLabel" },
                            { repo: snapshot.mavenStatus.localRepository },
                          )
                        : null,
                      snapshot.mavenStatus.missingCount > 0 &&
                      snapshot.mavenStatus.missingExamples.length > 0
                        ? intl.formatMessage(
                            { id: "settings.lsp.mavenMissingSummary" },
                            {
                              count: snapshot.mavenStatus.missingCount,
                              examples: snapshot.mavenStatus.missingExamples.join(", "),
                            },
                          )
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null}
                {id === "jdtls" && mavenMissing && !server.switchedOff && status === "available" ? (
                  <div
                    data-testid="lsp-maven-missing-notice"
                    role="status"
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-surface/60 px-3 py-2 text-ui-sm text-foreground-subtle"
                  >
                    <span className="min-w-0 flex-1">
                      {message(
                        snapshot?.autoFetchDependencies
                          ? "mavenDependenciesMissingWhenAutoFetchOn"
                          : "mavenDependenciesMissing",
                      )}
                    </span>
                    {!snapshot?.autoFetchDependencies && supportsAutoFetch ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        className="max-w-full whitespace-normal"
                        onClick={() =>
                          setAutoFetch(true, () =>
                            confirm({
                              title: message("autoFetchTitle"),
                              description: message("autoFetchWarning"),
                              confirmLabel: message("enableAutoFetch"),
                              showKeyboardHints: false,
                            }),
                          )
                        }
                      >
                        {message("enableMavenAutoFetch")}
                      </Button>
                    ) : dependencyStatus === "failed" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        className="max-w-full whitespace-normal"
                        onClick={retryDependencies}
                      >
                        <RotateCw className="size-3.5" aria-hidden="true" />
                        {message("retryDependencies")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </SettingsGroupCard>
      <p className="text-ui-sm text-foreground-subtle">{message("summary")}</p>
    </>
  );
}
