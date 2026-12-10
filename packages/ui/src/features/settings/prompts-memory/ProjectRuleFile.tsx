import { useState } from "react";
import { ChevronRight, FileText, Folder, Monitor } from "lucide-react";
import { replaceRemoteWorkspaceIdentityPath, type InstructionFile } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/shared/hooks/useWorkspaceServices.js";
import { usePromptRuleFile } from "@/features/settings/prompts-memory/hooks/usePromptRuleFile.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";

export type RuleDirectory = { workspacePath: string; workspaceIdentity?: string; label: string };

const fileName = "AGENTS.md";
const environment = (identity?: string) =>
  identity ? (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity) : undefined;

export function ProjectRuleFile({
  source,
  primary = false,
  shared,
  openGenerator,
}: {
  source: RuleDirectory;
  primary?: boolean;
  shared: boolean;
  openGenerator?: () => boolean;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const base = useBaseWorkspaceServices();
  const remoteEnvironment = environment(source.workspaceIdentity);
  const attachment = useRemoteWorkspaceSessionStore((state) =>
    remoteEnvironment
      ? Object.values(state.sessionsById).find(
          (session) => environment(session.workspaceIdentity) === remoteEnvironment,
        )
      : undefined,
  );
  const resolution = useWorkspaceServicesResolution(
    source.workspacePath,
    attachment?.sessionId,
    source.workspaceIdentity,
    attachment?.target,
  );
  const unavailable = Boolean(remoteEnvironment && !resolution.rpcReady);
  const service = remoteEnvironment ? resolution.services.fileService : base.fileService;
  const device = attachment?.target
    ? formatRemoteWorkspaceTargetSubtitle(attachment.target)
    : (remoteEnvironment ?? t("localEnvironment"));
  const label = source.label || getPathLeaf(source.workspacePath) || source.workspacePath;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{
    content: string;
    base: InstructionFile;
    service: typeof service;
  }>();
  const [generatorError, setGeneratorError] = useState(false);
  const { file, error, loading, saving, save, reload } = usePromptRuleFile(
    !unavailable && (primary || open) ? service : undefined,
    source.workspacePath,
  );
  const status =
    unavailable || (error && !file)
      ? "unavailable"
      : (file?.automatic?.status ?? (file ? (file.revision ? "loaded" : "missing") : undefined));
  const previewPath = file?.automatic?.path ?? file?.path;
  const canSeeContent =
    file?.revision != null &&
    (!file.automatic || (previewPath === file.path && status !== "unavailable"));
  const dirty = Boolean(draft && draft.content !== draft.base.content);
  const changedTarget = Boolean(
    draft && (draft.service !== service || (file && draft.base.path !== file.path)),
  );

  function changeOpen(next: boolean) {
    if (!next && (saving || dirty)) return;
    setDraft(undefined);
    setGeneratorError(false);
    setOpen(next);
  }

  async function saveDraft() {
    if (draft && !changedTarget && (await save(draft.content))) setDraft(undefined);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {primary ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-xl border border-card-border bg-card px-4 py-3">
          <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-foreground-subtle">
              <FileText aria-hidden className="size-4" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-ui-sm font-semibold" title={label}>
                {label}
              </p>
              <p className="wrap-anywhere font-mono text-ui-xs text-foreground-subtle">
                {previewPath ?? source.workspacePath}
              </p>
              <p className="text-ui-xs text-foreground-subtle">
                {device}
                {status && <> · {t(`ruleStatus.${status}`)}</>}
              </p>
            </div>
          </div>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" className="ms-auto shrink-0">
              {t("rulesFile")}
            </Button>
          </DialogTrigger>
        </div>
      ) : (
        <DialogTrigger asChild>
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-foreground-subtle">
              <Folder aria-hidden className="size-4" />
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block truncate text-ui-sm font-medium" title={label}>
                {label}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-foreground-subtle">
                <Monitor aria-hidden className="hidden size-3 shrink-0 sm:block" />
                <span className="max-w-24 truncate sm:max-w-36" title={device}>
                  {device}
                </span>
                <span aria-hidden>·</span>
                <span className="truncate font-mono" title={source.workspacePath}>
                  {source.workspacePath}
                </span>
              </span>
            </span>
            <span className="sr-only sm:not-sr-only sm:text-ui-xs sm:text-foreground-subtle">
              {t("rulesFile")}
            </span>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-foreground-subtle rtl:rotate-180"
            />
          </button>
        </DialogTrigger>
      )}
      <DialogContent
        showCloseButton={!dirty && !saving}
        className="flex min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      >
        <DialogHeader className="border-b border-border px-4 py-3 pe-14 sm:px-5 sm:pe-14">
          <DialogTitle className="font-mono text-ui-lg font-semibold">{fileName}</DialogTitle>
          <DialogDescription className="wrap-anywhere text-ui-sm">
            {label} · {device}
            <span className="block font-mono text-ui-xs">
              {draft?.base.path ?? previewPath ?? source.workspacePath}
            </span>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 px-4 py-3 sm:px-5">
          {loading && (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {t("loading")}
            </p>
          )}
          {status && !draft && (
            <p className="text-ui-sm text-foreground-subtle">{t(`ruleStatus.${status}`)}</p>
          )}
          {shared && (
            <p className="text-ui-xs text-foreground-subtle">{t("sharedWorkspaceRules")}</p>
          )}
          {draft ? (
            <Textarea
              autoFocus
              aria-label={fileName}
              value={draft.content}
              maxLength={131072}
              className="min-h-48 field-sizing-fixed resize-y font-mono"
              rows={12}
              disabled={saving}
              onChange={(event) => setDraft({ ...draft, content: event.target.value })}
            />
          ) : canSeeContent ? (
            <pre className="wrap-anywhere whitespace-pre-wrap rounded-xl border border-card-border bg-card p-3 font-mono text-ui-sm">
              {file.content}
            </pre>
          ) : (
            <ProjectRuleFacts file={file} />
          )}
          {changedTarget && (
            <p role="alert" className="text-ui-sm text-destructive">
              {t("ruleTargetChanged")}
            </p>
          )}
          {generatorError && (
            <p role="alert" className="text-ui-sm text-destructive">
              {t("generateNeedsProject")}
            </p>
          )}
          {error && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="wrap-anywhere text-ui-sm text-destructive">
                {error}
              </p>
              <Button size="sm" variant="outline" onClick={reload}>
                {t("reload")}
              </Button>
            </div>
          )}
        </DialogBody>
        {(draft || file) && (
          <DialogFooter className="flex-row flex-wrap justify-end border-t border-border px-4 py-3 sm:px-5">
            {draft ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setDraft(undefined)}
                >
                  {intl.formatMessage({ id: "common.cancel" })}
                </Button>
                <Button
                  size="sm"
                  disabled={
                    !file ||
                    saving ||
                    changedTarget ||
                    (file.revision !== null && draft.content === file.content)
                  }
                  onClick={() => void saveDraft()}
                >
                  {file?.revision === null ? t("createRules") : t("saveRules")}
                </Button>
              </>
            ) : (
              file && (
                <>
                  {file.revision === null && openGenerator && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (openGenerator()) changeOpen(false);
                        else setGeneratorError(true);
                      }}
                    >
                      {t("generate")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setDraft({ content: file.content, base: file, service })}
                  >
                    {t("editRules")}
                  </Button>
                </>
              )
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProjectRuleFacts({ file }: { file?: InstructionFile }) {
  const facts = file?.automatic?.facts;
  if (!facts) return null;
  return (
    <ul className="flex min-w-0 flex-wrap gap-2 text-ui-xs text-foreground-subtle">
      {[
        ...(facts.packageManager ? [facts.packageManager] : []),
        ...facts.files,
        ...facts.scripts,
      ].map((name, index) => (
        <li
          key={`${index}:${name}`}
          className="wrap-anywhere rounded-md border border-card-border bg-card px-2 py-1 font-mono"
        >
          {name}
        </li>
      ))}
    </ul>
  );
}
