import { useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import {
  getProjectPromptFallback,
  listPromptGroups,
  promptGroupKey,
  type ProjectPromptFallback,
  type PromptEntry,
  type PromptGroup,
  type PromptLibrary,
  type PromptLibraryChange,
} from "@lcode/shared";
import type { IModelSelectionService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PromptEntryEditor } from "./PromptEntryEditor.js";
import { PromptGroupEditor } from "./PromptGroupEditor.js";
import { PromptLibraryTree, type PromptTreeGroup } from "./PromptLibraryTree.js";
import { PromptSelect } from "./PromptSelect.js";
import { SettingsGroupCard, SettingsRow } from "./SettingsPageParts.js";

type EditDialog =
  | { kind: "group"; group?: PromptTreeGroup }
  | { kind: "prompt"; group: PromptGroup; promptId?: string }
  | { kind: "preview"; prompt: PromptEntry };

function fallbackKey(fallback: ProjectPromptFallback): string {
  if (fallback.kind === "none") return "";
  if (fallback.kind === "prompt") return `prompt:${fallback.promptId}`;
  return `group:${promptGroupKey(fallback)}`;
}

export function PromptLibraryManager({
  library,
  project,
  modelService,
  change,
}: {
  library: PromptLibrary;
  project: string;
  modelService?: IModelSelectionService;
  change(update: PromptLibraryChange): Promise<PromptLibrary>;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const groups = useMemo(
    () =>
      listPromptGroups(library, project).sort((left, right) =>
        left.folders.join(" / ").localeCompare(right.folders.join(" / ")),
      ),
    [library, project],
  );
  const [editor, setEditor] = useState<EditDialog>();
  const editedPromptId = editor?.kind === "prompt" ? editor.promptId : undefined;
  const editedPrompt = library.prompts.find((prompt) => prompt.id === editedPromptId);
  const launcher = useRef<HTMLElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const fallback = getProjectPromptFallback(library, project);
  const fallbackPromptId =
    fallback.kind === "prompt"
      ? fallback.promptId
      : fallback.kind === "group"
        ? groups.find((group) => promptGroupKey(group) === promptGroupKey(fallback))
            ?.defaultPromptId
        : undefined;
  const bindingCounts = new Map<string, number>();
  for (const plan of library.plans) {
    if (plan.project === project)
      bindingCounts.set(plan.promptId, (bindingCounts.get(plan.promptId) ?? 0) + 1);
  }
  function promptUsage(promptId: string) {
    if (!project) return undefined;
    const count = bindingCounts.get(promptId) ?? 0;
    const bindings = count
      ? intl.formatMessage(
          { id: count === 1 ? "settings.prompts.boundModel" : "settings.prompts.boundModels" },
          { count },
        )
      : "";
    const fallbackUse = fallbackPromptId === promptId ? t("fallbackUsage") : "";
    return [bindings, fallbackUse].filter(Boolean).join(" · ") || t("unusedPrompt");
  }
  const fallbackOptions: Array<{ fallback: ProjectPromptFallback; label: string }> = [
    { fallback: { kind: "none" }, label: t("baseOnly") },
  ];
  if (project) {
    for (const group of groups) {
      const groupName = group.folders.join(" / ") || t("ungrouped");
      const name = group.project ? groupName : `${groupName} (${t("personal")})`;
      for (const prompt of group.prompts) {
        fallbackOptions.push({
          fallback: { kind: "prompt", promptId: prompt.id },
          label: `${t("projectDefault")} · ${name} / ${prompt.title}`,
        });
      }
      fallbackOptions.push({
        fallback: { kind: "group", folders: group.folders, project: group.project },
        label: `${t("groupDefaultOption")} · ${name}${group.defaultPromptId ? "" : ` (${t("noGroupDefault")})`}`,
      });
    }
  }

  function open(value: EditDialog) {
    launcher.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError("");
    setEditor(value);
  }

  function close() {
    setEditor(undefined);
    setError("");
  }

  async function mutate(update: PromptLibraryChange) {
    setPending(true);
    setError("");
    try {
      const saved = await change(update);
      if (update.kind === "savePrompt" && !update.id) {
        const previousIds = new Set(library.prompts.map((prompt) => prompt.id));
        const created = saved.prompts.find((prompt) => !previousIds.has(prompt.id));
        if (created) {
          setEditor((current) =>
            current?.kind === "prompt" && !current.promptId
              ? { ...current, promptId: created.id }
              : current,
          );
        }
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="min-w-0 space-y-4">
      <p className="text-ui-sm leading-relaxed text-foreground-subtle">{t("modelPromptsHint")}</p>
      {project && (
        <SettingsGroupCard>
          <SettingsRow
            label={t("projectFallback")}
            description={t("fallbackHint")}
            controlLayout="wide"
            control={
              <PromptSelect
                label={t("projectFallback")}
                hideLabel
                value={fallbackKey(fallback)}
                disabled={pending}
                onChange={(value) => {
                  const option = fallbackOptions.find(
                    ({ fallback }) => fallbackKey(fallback) === value,
                  );
                  if (option)
                    void mutate({
                      kind: "setProjectPromptFallback",
                      project,
                      fallback: option.fallback,
                    });
                }}
                options={fallbackOptions.map(({ fallback, label }) => ({
                  value: fallbackKey(fallback),
                  label,
                }))}
              />
            }
          />
          <SettingsRow
            label={t("autoApply")}
            description={t("autoApplyHint")}
            control={
              <Switch
                aria-label={t("autoApply")}
                disabled={pending}
                checked={!library.autoApplyDisabledProjects?.includes(project)}
                onCheckedChange={(enabled) =>
                  void mutate({ kind: "setProjectPromptAutoApply", project, enabled })
                }
              />
            }
          />
        </SettingsGroupCard>
      )}
      <section className="min-w-0 rounded-xl border border-card-border bg-card">
        <header className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h3 className="text-ui-base font-semibold">{t("library")}</h3>
          <Button
            ref={createButton}
            size="sm"
            variant="outline"
            onClick={() => open({ kind: "group" })}
          >
            <Plus aria-hidden className="size-4" />
            {t("newGroup")}
          </Button>
        </header>
        {groups.length === 0 && (
          <p className="px-4 py-4 text-ui-sm text-foreground-subtle">{t("emptyTree")}</p>
        )}
        <PromptLibraryTree
          groups={groups}
          showGroupScope={Boolean(project)}
          promptUsage={promptUsage}
          actions={{
            addPrompt: (group) => open({ kind: "prompt", group }),
            editGroup: (group) => open({ kind: "group", group }),
            editPrompt: (group, prompt) => open({ kind: "prompt", group, promptId: prompt.id }),
            preview: (prompt) => open({ kind: "preview", prompt }),
          }}
        />
      </section>
      {!editor && error && (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      )}
      <Dialog
        open={Boolean(editor)}
        onOpenChange={(value) => {
          if (!value && !pending) close();
        }}
      >
        {editor && (
          <DialogContent
            className={
              editor.kind === "prompt"
                ? "flex h-[min(38rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
                : "flex flex-col overflow-hidden sm:max-w-xl"
            }
            {...(editor.kind !== "prompt" && { "aria-describedby": undefined })}
            onInteractOutside={(event) => {
              // 编辑表单的遮罩点击不能代替显式关闭，否则会丢失未保存的正文和绑定草稿。
              if (editor.kind !== "preview") event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (launcher.current?.isConnected ? launcher.current : createButton.current)?.focus();
            }}
          >
            <DialogHeader
              className={
                editor.kind === "prompt" ? "px-4 pt-4 pb-2 pe-14 sm:px-6 sm:pe-14" : "pe-10"
              }
            >
              <DialogTitle className="wrap-anywhere text-ui-lg font-semibold">
                {editor.kind === "group"
                  ? t(editor.group ? "editGroup" : "newGroup")
                  : editor.kind === "preview"
                    ? editor.prompt.title
                    : (editedPrompt?.title ?? t("new"))}
              </DialogTitle>
              {editor.kind === "prompt" && (
                <DialogDescription className="text-ui-sm">
                  {editedPrompt
                    ? (promptUsage(editedPrompt.id) ?? t("promptEditorHint"))
                    : t("promptEditorHint")}
                </DialogDescription>
              )}
            </DialogHeader>
            {error && (
              <p
                role="alert"
                className="wrap-anywhere px-4 py-2 text-ui-sm text-destructive sm:px-6"
              >
                {error}
              </p>
            )}
            {editor.kind === "prompt" ? (
              <PromptEntryEditor
                group={editor.group}
                prompt={editedPrompt}
                groups={groups.filter((group) => group.project === editor.group.project)}
                onClose={close}
                project={project}
                plans={library.plans.filter((plan) => plan.promptId === editedPromptId)}
                modelService={modelService}
                mutate={mutate}
                pending={pending}
                error={error}
              />
            ) : (
              <DialogBody className="space-y-3">
                {editor.kind === "group" && (
                  <PromptGroupEditor
                    group={editor.group}
                    error={error}
                    project={project}
                    pending={pending}
                    mutate={mutate}
                    close={close}
                  />
                )}
                {editor.kind === "preview" && (
                  <pre className="whitespace-pre-wrap break-words text-ui-sm font-mono">
                    {editor.prompt.versions.at(-1)?.content}
                  </pre>
                )}
              </DialogBody>
            )}
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
