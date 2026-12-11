import type { IFileService } from "@lcode/services";
import { useState } from "react";
import { ProjectRuleTrigger } from "./ProjectRuleTrigger.js";
import { DIRECTORY_RULE_INHERIT_MARKER, type InstructionFile } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { RuleSuggestionList } from "./RuleSuggestionList.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useRuleDirectoryService, type RuleDirectory } from "./hooks/useRuleDirectoryService.js";
import { usePromptRuleFile } from "@/features/settings/prompts-memory/hooks/usePromptRuleFile.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf, joinFilePath } from "@/shared/lib/path.js";

const fileName = "AGENTS.md";
export function ProjectRuleFile({
  source,
  primary = false,
  primaryMember,
  shared,
  projectId,
  suggestionService,
  openGenerator,
}: {
  source: RuleDirectory;
  primary?: boolean;
  primaryMember?: boolean;
  shared: boolean;
  projectId?: string;
  suggestionService?: IFileService;
  openGenerator?: () => boolean;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const { unavailable, service, device } = useRuleDirectoryService(source);
  const label = source.label || getPathLeaf(source.workspacePath) || source.workspacePath;
  const [open, setOpen] = useState(false);
  const [subdir, setSubdir] = useState("");
  const [viewDir, setViewDir] = useState(source.workspacePath);
  const root = source.memberRoot ?? source.workspacePath;
  const [draft, setDraft] = useState<{
    content: string;
    base: InstructionFile;
    operationId: string;
    suggestionId?: string;
    directoryTarget?: boolean;
    service: typeof service;
  }>();
  const [reviewError, setReviewError] = useState("");
  const [generatorError, setGeneratorError] = useState(false);
  const { file, error, loading, saving, save, undo, reload } = usePromptRuleFile(
    !unavailable && (primary || open) ? service : undefined,
    viewDir,
    root,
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
    draft &&
    ((draft.base.targetId
      ? draft.base.targetId !== (draft.directoryTarget ? file?.directoryTargetId : file?.targetId)
      : draft.service !== service) ||
      unavailable ||
      (file && draft.base.path !== (draft.directoryTarget ? file.directoryTargetPath : file.path))),
  );

  function changeOpen(next: boolean) {
    if (!next && (saving || dirty)) return;
    setDraft(undefined);
    setGeneratorError(false);
    setReviewError("");
    setOpen(next);
  }

  const suggestionScope = {
    directory: viewDir,
    workspaceIdentity: source.workspaceIdentity,
    projectId,
    deviceId: source.source?.kind === "remote" ? source.source.deviceId : undefined,
  };
  async function saveDraft() {
    setReviewError("");
    if (draft?.suggestionId) {
      try {
        const latest = await suggestionService?.readRuleSuggestions?.(suggestionScope);
        if (!latest?.pending.some((item) => item.id === draft.suggestionId)) {
          setReviewError(t("ruleEvidenceChanged"));
          return;
        }
      } catch (error) {
        setReviewError(String(error));
        return;
      }
    }
    if (
      !draft ||
      changedTarget ||
      !(await save(draft.content, draft.base, draft.directoryTarget, draft.operationId))
    )
      return;
    setDraft(undefined);
    if (draft.suggestionId)
      await suggestionService
        ?.changeRuleSuggestions?.(suggestionScope, { type: "dismiss", id: draft.suggestionId })
        .catch(() => undefined);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <ProjectRuleTrigger
        primary={primary}
        primaryMember={primaryMember}
        label={label}
        device={device}
        path={source.workspacePath}
        previewPath={previewPath}
        status={status}
      />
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
          {!draft && (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setViewDir(joinFilePath(root, subdir.trim()));
              }}
            >
              <Input
                aria-label={t("subdirectory")}
                placeholder={t("subdirectory")}
                value={subdir}
                onChange={(e) => setSubdir(e.target.value)}
              />
              <Button size="sm" variant="outline" type="submit" disabled={saving || unavailable}>
                {t("viewRules")}
              </Button>
            </form>
          )}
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
          {file?.automatic?.sources && !draft && (
            <ul className="space-y-1 text-ui-xs text-foreground-subtle">
              {file.automatic.sources.map((layer) => (
                <li key={layer.path} className="wrap-anywhere font-mono">
                  {layer.path}
                </li>
              ))}
            </ul>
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
              onChange={(event) =>
                setDraft({
                  ...draft,
                  operationId: crypto.randomUUID(),
                  content: event.target.value,
                })
              }
            />
          ) : canSeeContent ? (
            <pre className="wrap-anywhere whitespace-pre-wrap rounded-xl border border-card-border bg-card p-3 font-mono text-ui-sm">
              {file.effectiveContent ?? file.content}
            </pre>
          ) : (
            <ProjectRuleFacts file={file} />
          )}
          {file?.pendingOperationId && (
            <p role="status" className="text-ui-sm">
              {t("unknownRuleOutcome")}
            </p>
          )}
          {open && suggestionService && file?.directoryTargetPath && !draft && !unavailable && (
            <RuleSuggestionList
              key={JSON.stringify([viewDir, source.workspaceIdentity, projectId])}
              service={suggestionService}
              scope={suggestionScope}
              onReview={(item) => {
                const exact = file.directoryTargetPath!;
                const inherited = file.path !== exact;
                const base = inherited
                  ? {
                      ...file,
                      path: exact,
                      targetId: file.directoryTargetId,
                      revision: null,
                      content: "",
                    }
                  : file;
                const newline = base.content.includes("\r\n") ? "\r\n" : "\n";
                const prefix = inherited ? DIRECTORY_RULE_INHERIT_MARKER : base.content;
                const clause = `- ${item.text}`;
                const content = prefix.split(/\r?\n/u).includes(clause)
                  ? prefix
                  : `${prefix}${prefix ? newline : ""}${clause}${newline}`;
                setDraft({
                  content,
                  base,
                  directoryTarget: true,
                  service,
                  operationId: crypto.randomUUID(),
                  suggestionId: item.id,
                });
              }}
            />
          )}
          {reviewError && (
            <p role="alert" className="text-ui-sm text-destructive">
              {reviewError}
            </p>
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
                  disabled={!file || saving || changedTarget || !dirty}
                  onClick={() => void saveDraft()}
                >
                  {draft.base.revision === null ? t("createRules") : t("saveRules")}
                </Button>
              </>
            ) : (
              file && (
                <>
                  {file.lastOperationId && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={saving || unavailable}
                      onClick={() => void undo()}
                    >
                      {t("undoRule")}
                    </Button>
                  )}
                  {file.directoryTargetPath && file.directoryTargetPath !== file.path && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setDraft({
                          content: `${DIRECTORY_RULE_INHERIT_MARKER}\n\n`,
                          base: {
                            ...file,
                            path: file.directoryTargetPath!,
                            targetId: file.directoryTargetId,
                            content: "",
                            revision: null,
                          },
                          directoryTarget: true,
                          operationId: crypto.randomUUID(),
                          service,
                        })
                      }
                    >
                      {t("addDirectoryRule")}
                    </Button>
                  )}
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
                    onClick={() =>
                      setDraft({
                        content: file.content,
                        base: file,
                        service,
                        operationId: crypto.randomUUID(),
                      })
                    }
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
