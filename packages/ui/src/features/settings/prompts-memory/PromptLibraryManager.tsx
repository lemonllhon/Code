import { useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import {
  listPromptGroups,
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
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { PromptBindingProject } from "./PromptModelBindings.js";
import { PromptEntryEditor } from "./PromptEntryEditor.js";
import { PromptGroupEditor } from "./PromptGroupEditor.js";
import { PromptLibraryTree, type PromptTreeGroup } from "./PromptLibraryTree.js";

type EditDialog =
  | { kind: "group"; group?: PromptTreeGroup }
  | { kind: "prompt"; group: PromptGroup; promptId?: string }
  | { kind: "preview"; prompt: PromptEntry };

export function PromptLibraryManager({
  library,
  projects,
  modelService,
  change,
}: {
  library: PromptLibrary;
  projects: PromptBindingProject[];
  modelService?: IModelSelectionService;
  change(update: PromptLibraryChange): Promise<PromptLibrary>;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const groups = useMemo(
    () =>
      listPromptGroups(library).sort((left, right) =>
        left.folders.join(" / ").localeCompare(right.folders.join(" / ")),
      ),
    [library],
  );
  const [editor, setEditor] = useState<EditDialog>();
  const editedPromptId = editor?.kind === "prompt" ? editor.promptId : undefined;
  const editedPrompt = library.prompts.find((prompt) => prompt.id === editedPromptId);
  const launcher = useRef<HTMLElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const projectsByPrompt = new Map<string, Set<string>>();
  for (const plan of library.plans) {
    const projectKeys = projectsByPrompt.get(plan.promptId) ?? new Set();
    projectKeys.add(plan.project);
    projectsByPrompt.set(plan.promptId, projectKeys);
  }
  function promptUsage(promptId: string) {
    const count = projectsByPrompt.get(promptId)?.size;
    return count
      ? intl.formatMessage({ id: "settings.prompts.boundProjects" }, { count })
      : undefined;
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
          projectLabel={(key) => projects.find(({ value }) => value === key)?.label ?? key}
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
                projects={projects}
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
