import { RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import {
  getCurrentWorkspaceTab,
  isSettingsTab,
  isWorkspaceTab,
} from "@/features/app-shell/store/tabStore.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspServerEditor } from "./LspServerEditor.js";

export function LanguageServersSection({ isDesktop }: { isDesktop: boolean }) {
  const { intl } = useLCodeIntl();
  const target = useTabStore((state) => {
    const path = state.activeWorkspacePath;
    const tab = getCurrentWorkspaceTab(state);
    if (!isDesktop || state.activeWorkspaceIdentity?.trim() || tab?.workspaceIdentity?.trim()) {
      return "remote";
    }
    if (!path || tab?.workspacePath !== path) return null;
    // 组合与普通项目可共用主目录，优先核对来源标签；来源失效时不能授权同名回退目标。
    const active = state.tabs.find((item) => item.id === state.activeTabId);
    const source = active && isSettingsTab(active) ? active.returnWorkspaceTabId : undefined;
    if (
      source
        ? source !== tab.id
        : state.tabs.filter((item) => isWorkspaceTab(item) && item.workspacePath === path)
            .length !== 1
    )
      return null;
    return tab.remoteSessionId || tab.remoteTarget || tab.remoteHistoryId ? "remote" : tab;
  });
  return (
    <div data-testid="lsp-settings" className="min-w-0 text-ui-base [overflow-wrap:anywhere]">
      {target && target !== "remote" ? (
        <LocalLanguageServers
          key={JSON.stringify([target.id, target.workspacePath])}
          workspacePath={target.workspacePath}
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

function LocalLanguageServers({ workspacePath }: { workspacePath: string }) {
  const { intl } = useLCodeIntl();
  const { snapshot, pending, change, refresh, result, reload, readServers, saveServers } =
    useLspSettings(workspacePath);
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
          <SettingsRow
            label={message("workspace")}
            description={
              <>
                <bdi className="block font-mono text-foreground">{snapshot.root}</bdi>
                {message("warning")}
              </>
            }
            control={
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => change("trusted", !snapshot.trusted)}
              >
                {message(snapshot.trusted ? "revoke" : "authorize")}
              </Button>
            }
          />
          <SettingsRow
            label={message("configuration")}
            description={message(snapshot.source)}
            control={<LspServerEditor pending={pending} read={readServers} save={saveServers} />}
          />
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
      {result ? (
        <p
          className="text-ui-sm text-foreground-subtle"
          role={result === "reloadFailed" || result === "editorFailed" ? "alert" : "status"}
        >
          {message(result)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {snapshot ? <h3 className="font-medium">{message("status")}</h3> : null}
        <Button variant="outline" size="sm" disabled={pending} onClick={refresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "common.refresh" })}
        </Button>
      </div>
      {!snapshot && pending ? (
        <p role="status">{intl.formatMessage({ id: "common.loading" })}</p>
      ) : !snapshot?.servers ? (
        <p role="alert" className="text-foreground">
          {message(snapshot ? "unavailable" : "error")}
        </p>
      ) : snapshot.servers.length === 0 ? (
        <p className="text-foreground-subtle">{message("empty")}</p>
      ) : (
        <>
          <SettingsGroupCard>
            <ul className="divide-y divide-border" aria-live="polite">
              {snapshot.servers.map(({ id, status, detail }) => (
                <li
                  key={id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
                >
                  <bdi className="min-w-0 font-mono">{id}</bdi>
                  <span
                    className={
                      status === "available"
                        ? "font-medium text-foreground"
                        : "text-foreground-subtle"
                    }
                  >
                    {message(status)}
                    {detail ? ` · ${detail}` : null}
                  </span>
                </li>
              ))}
            </ul>
          </SettingsGroupCard>
          <p className="text-ui-sm text-foreground-subtle">{message("summary")}</p>
        </>
      )}
    </div>
  );
}
