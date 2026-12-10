import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowDownUp,
  GitBranch,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useGitNetwork } from "@/features/git/hooks/useGitNetwork.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { GitRemoteEditor } from "./GitRemoteEditor.js";
import { GitRepositoryImportForm } from "@/features/git/workspace/GitRepositoryImportForm.js";
import { GitPublicationHost } from "@/features/git/action-menu/GitPublicationPortal.js";
import { GitRemoteAuthentication } from "./GitRemoteAuthentication.js";

export function GitNetworkPane(props: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  onRefresh?: () => void;
  publicationScope?: string;
  visible?: boolean;
}) {
  const network = useGitNetwork(props);
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `git.network.${key}` });
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [upstream, setUpstream] = useState("");
  const { snapshot, confirmation, receipt } = network;
  const remotes = snapshot?.remotes ?? [];
  const targets = selected.filter((name) => remotes.some((remote) => remote.name === name));
  const canConfirm =
    network.ready &&
    (confirmation?.kind !== "fast-forward" || confirmation.preview.reason === "ready");
  const receiptUnknown = receipt?.status === "unknown" || receipt?.status === "running";
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-ui-sm"
      data-testid="git-network-pane"
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <GitBranch className="size-3.5 shrink-0 text-foreground-subtle" />
        <span className="min-w-0 flex-1 truncate" title={snapshot?.branch ?? undefined}>
          {snapshot?.branch ?? t("detached")}
        </span>
        <span className="shrink-0 text-ui-xs text-foreground-subtle" title={t("counts")}>
          ↑{snapshot?.ahead ?? 0} ↓{snapshot?.behind ?? 0}
        </span>
        <TooltipButton
          size="icon-sm"
          variant="ghost"
          hint={t("refresh")}
          aria-label={t("refresh")}
          disabled={network.pending}
          onClick={network.refresh}
        >
          <RefreshCw className={network.pending ? "size-3.5 animate-spin" : "size-3.5"} />
        </TooltipButton>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <GitRemoteAuthentication {...props} revision={snapshot?.revision} />
        {network.error ? (
          <p
            role="alert"
            className="break-words px-3 py-2 text-ui-sm text-destructive"
            data-testid="git-network-error"
          >
            {t(network.error)}
          </p>
        ) : null}
        {network.error && !snapshot ? (
          <div className="border-b border-border px-3 py-2">
            <GitRepositoryImportForm
              initialDirectory={props.workspacePath}
              workspaceIdentity={props.workspaceIdentity}
              workspaceRemoteSessionId={props.workspaceRemoteSessionId}
              onImported={() => {
                network.refresh();
                props.onRefresh?.();
              }}
            />
          </div>
        ) : null}
        <div className="space-y-2 border-b border-border px-3 py-2">
          <p
            className="truncate text-ui-xs text-foreground-subtle"
            title={snapshot?.upstream ?? undefined}
          >
            {t("upstream")}: {snapshot?.upstream ?? "—"}
          </p>
          <div className="flex min-w-0 gap-1">
            <OptionSelect
              label={t("upstream")}
              className="min-w-0 flex-1"
              value={upstream}
              disabled={!network.ready || !snapshot?.branch}
              onChange={setUpstream}
              options={[
                { value: "", label: t("selectUpstream") },
                { value: "none", label: t("unsetTracking") },
                ...(snapshot?.remoteBranches ?? []).map(({ remote, branch }) => ({
                  value: `${remote}/${branch}`,
                  label: `${remote}/${branch}`,
                })),
              ]}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!network.ready || !upstream}
              onClick={() => {
                const target = snapshot?.remoteBranches.find(
                  (item) => `${item.remote}/${item.branch}` === upstream,
                );
                if (upstream === "none" || target)
                  network.prepareTracking(
                    target ? { remote: target.remote, branch: target.branch } : null,
                  );
              }}
            >
              {t("setTracking")}
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
          <span className="flex-1 font-medium">{t("title")}</span>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label={t("add")}
            hint={t("add")}
            disabled={!network.ready}
            onClick={() => {
              setEditing("");
              setRenaming(null);
            }}
          >
            <Plus className="size-3.5" />
          </TooltipButton>
        </div>
        {remotes.length === 0 && snapshot ? (
          <p className="px-3 py-4 text-ui-sm text-foreground-subtle">{t("empty")}</p>
        ) : null}
        {remotes.map((remote) => (
          <div key={remote.name} className="border-b border-border">
            <div className="group flex items-center gap-2 px-3 py-1.5 hover:bg-surface-hover">
              <label className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 has-disabled:cursor-not-allowed">
                <Checkbox
                  aria-label={`${t("selectRemote")} ${remote.name}`}
                  checked={targets.includes(remote.name)}
                  disabled={!network.ready}
                  onCheckedChange={(checked) =>
                    setSelected((current) =>
                      checked === true
                        ? [...current, remote.name]
                        : current.filter((name) => name !== remote.name),
                    )
                  }
                />
                <span className="min-w-0 truncate font-medium">{remote.name}</span>
              </label>
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("edit")} ${remote.name}`}
                hint={t("edit")}
                disabled={!network.ready}
                onClick={() => {
                  setEditing(remote.name);
                  setRenaming(null);
                }}
              >
                <Pencil className="size-3.5" />
              </TooltipButton>
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("rename")} ${remote.name}`}
                hint={t("rename")}
                disabled={!network.ready}
                onClick={() => {
                  setRenaming(remote.name);
                  setNewName(remote.name);
                  setEditing(null);
                }}
              >
                <ArrowDownUp className="size-3.5" />
              </TooltipButton>
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label={`${t("remove")} ${remote.name}`}
                hint={t("remove")}
                disabled={!network.ready}
                onClick={() => network.prepareRemote({ action: "remove", name: remote.name })}
              >
                <Trash2 className="size-3.5" />
              </TooltipButton>
            </div>
            <div className="space-y-0.5 px-8 pb-2 text-ui-xs text-foreground-subtle">
              {remote.fetchUrls.map((url, index) => (
                <p key={`fetch-${index}`} className="break-all">
                  <span className="mr-2">Fetch</span>
                  {url}
                </p>
              ))}
              {remote.pushUrls.length ? (
                remote.pushUrls.map((url, index) => (
                  <p key={`push-${index}`} className="break-all">
                    <span className="mr-2">Push</span>
                    {url}
                  </p>
                ))
              ) : (
                <p>Push · {t("inheritFetch")}</p>
              )}
            </div>
          </div>
        ))}
        {editing !== null ? (
          <GitRemoteEditor
            key={editing}
            remote={remotes.find((remote) => remote.name === editing) ?? null}
            pending={!network.ready}
            onCancel={() => setEditing(null)}
            onSave={(params) => {
              network.prepareRemote(params);
              setEditing(null);
            }}
          />
        ) : null}
        {renaming !== null ? (
          <form
            className="flex gap-1 border-b border-border px-3 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              network.prepareRemote({ action: "rename", name: renaming, newName: newName.trim() });
              setRenaming(null);
            }}
          >
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              aria-label={t("newName")}
              autoFocus
            />
            <Button size="sm" type="submit" disabled={!network.ready || !newName.trim()}>
              {t("reviewChanges")}
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setRenaming(null)}>
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
          </form>
        ) : null}
        {props.publicationScope ? (
          <GitPublicationHost scope={props.publicationScope} visible={props.visible !== false} />
        ) : null}
        {confirmation ? (
          <section
            className="space-y-2 border-b border-border bg-surface px-3 py-3"
            data-testid="git-network-confirmation"
          >
            <p className="font-medium">
              {t(confirmation.kind === "fast-forward" ? "update" : "confirmConfig")}
            </p>
            {confirmation.kind === "fast-forward" ? (
              <>
                <p className="break-all font-mono text-ui-xs">
                  {confirmation.preview.branch} ← {confirmation.preview.upstream}
                </p>
                <p className="break-all font-mono text-ui-xs">
                  {confirmation.preview.head?.slice(0, 12) ?? "—"} →{" "}
                  {confirmation.preview.target?.slice(0, 12) ?? "—"}
                </p>
                <p role="status" className="text-ui-sm text-foreground-subtle">
                  {t(`reason.${confirmation.preview.reason}`)}
                </p>
              </>
            ) : confirmation.kind === "tracking" ? (
              <p className="break-all">
                {confirmation.params.branch} →{" "}
                {confirmation.params.upstream
                  ? `${confirmation.params.upstream.remote}/${confirmation.params.upstream.branch}`
                  : t("unsetTracking")}
              </p>
            ) : (
              <>
                <p className="break-all">
                  {t(confirmation.params.action)} · {confirmation.params.name}
                  {confirmation.params.newName ? ` → ${confirmation.params.newName}` : ""}
                </p>
                {confirmation.params.fetchUrls?.map((url, index) => (
                  <p className="break-all text-ui-xs" key={`f${index}`}>
                    Fetch · {url}
                  </p>
                ))}
                {confirmation.params.pushUrls?.map((url, index) => (
                  <p className="break-all text-ui-xs" key={`p${index}`}>
                    Push · {url}
                  </p>
                ))}
                <p className="text-ui-xs text-foreground-subtle">
                  {t(confirmation.params.action === "remove" ? "removeHint" : "configHint")}
                </p>
              </>
            )}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={network.pending} onClick={network.cancel}>
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                size="sm"
                data-testid="git-network-confirm"
                disabled={!canConfirm}
                onClick={network.confirm}
              >
                {t("confirm")}
              </Button>
            </div>
          </section>
        ) : null}
        {receipt ? (
          <section
            className="m-2 space-y-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs"
            role="status"
            data-testid="git-network-receipt"
          >
            <p className="font-medium text-foreground">
              {t(`kind.${receipt.kind}`)} · {t(`status.${receipt.status}`)}
            </p>
            <p className="text-foreground-subtle">{receipt.finishedAt ?? receipt.startedAt}</p>
            {receipt.results?.map((result) => (
              <p key={result.remote}>
                {result.remote} · {t(`status.${result.status}`)}
              </p>
            ))}
            {receipt.code ? (
              <p className="break-words text-destructive">{t(`error.${receipt.code}`)}</p>
            ) : null}
            {receiptUnknown ? <p className="text-foreground-subtle">{t("unknownHint")}</p> : null}
          </section>
        ) : null}
        {snapshot?.branches.length ? (
          <Disclosure
            label={`${t("localBranches")} · ${snapshot.branches.length}`}
            className="px-1 py-1"
          >
            <ul className="max-h-48 overflow-y-auto overscroll-contain px-2 py-1 text-ui-xs">
              {snapshot.branches.map((branch) => (
                <li key={branch.name} className="wrap-anywhere py-1">
                  {branch.name} → {branch.upstream ?? "—"}
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!network.ready || !targets.length}
          onClick={() => network.fetch(targets)}
          data-testid="git-network-fetch"
        >
          <ArrowDownToLine className="mr-1 size-3.5" />
          Fetch{targets.length ? ` (${targets.length})` : ""}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!network.ready}
          onClick={network.preview}
          data-testid="git-network-update"
        >
          {t("update")}
        </Button>
        <span className="text-ui-xs text-foreground-subtle">{t("localRefreshHint")}</span>
      </footer>
    </section>
  );
}
