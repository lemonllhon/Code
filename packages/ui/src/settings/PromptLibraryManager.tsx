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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PromptEntryEditor, PromptSelect } from "./PromptEntryEditor.js";
import { PromptLibraryTree, type PromptTreeGroup } from "./PromptLibraryTree.js";

type EditDialog =
  | { kind: "group"; group?: PromptTreeGroup }
  | { kind: "prompt"; group: PromptGroup; prompt?: PromptEntry }
  | { kind: "preview"; prompt: PromptEntry };

function fallbackKey(fallback: ProjectPromptFallback): string {
  switch (fallback.kind) {
    case "none":
      return "";
    case "prompt":
      return `prompt:${fallback.promptId}`;
    case "group":
      return `group:${promptGroupKey(fallback)}`;
  }
}

function GroupEditor({
  group,
  project,
  pending,
  mutate,
  close,
}: {
  group?: PromptTreeGroup;
  project: string;
  pending: boolean;
  mutate(change: PromptLibraryChange): Promise<boolean>;
  close(): void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [name, setName] = useState(group?.folders.join(" / ") ?? "");
  const [defaultPromptId, setDefaultPromptId] = useState(group?.defaultPromptId ?? "");
  const [deleting, setDeleting] = useState(false);
  if (deleting && group) {
    return (
      <div className="min-w-0 space-y-3">
        <p className="text-ui-sm">
          {intl.formatMessage(
            { id: "settings.prompts.confirmGroupDeletion" },
            {
              count: group.prompts.length,
            },
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="destructive"
            disabled={pending}
            onClick={async () => {
              if (
                await mutate({
                  kind: "deleteGroup",
                  project: group.project,
                  folders: group.folders,
                })
              )
                close();
            }}
          >
            {t("deleteGroup")}
          </Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDeleting(false)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim() || pending) return;
        if (
          await mutate({
            kind: "saveGroup",
            project: group ? group.project : project || undefined,
            previousFolders: group?.folders,
            name,
            defaultPromptId: defaultPromptId || null,
          })
        )
          close();
      }}
    >
      <label className="block space-y-1 text-ui-sm">
        {t("groupName")}
        <Input
          value={name}
          maxLength={160}
          required
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {group && (
        <PromptSelect
          label={t("groupDefault")}
          value={defaultPromptId}
          disabled={pending}
          onChange={setDefaultPromptId}
          options={[
            { value: "", label: t("noGroupDefault") },
            ...group.prompts.map((prompt) => ({ value: prompt.id, label: prompt.title })),
          ]}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending || !name.trim()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        {group && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => setDeleting(true)}
          >
            {t("deleteGroup")}
          </Button>
        )}
      </div>
    </form>
  );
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
  change(update: PromptLibraryChange): Promise<unknown>;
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
  const launcher = useRef<HTMLElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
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
      await change(update);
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
      {project && (
        <div className="flex flex-wrap items-end gap-4 border-b border-border pb-3">
          <PromptSelect
            label={t("projectFallback")}
            value={fallbackKey(getProjectPromptFallback(library, project))}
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
          <label className="flex items-center gap-2 pb-1 text-ui-sm">
            <Switch
              disabled={pending}
              checked={!library.autoApplyDisabledProjects?.includes(project)}
              onCheckedChange={(enabled) =>
                void mutate({ kind: "setProjectPromptAutoApply", project, enabled })
              }
            />
            {t("autoApply")}
          </label>
          <p className="w-full text-ui-sm text-foreground-subtle">{t("autoApplyHint")}</p>
        </div>
      )}
      <div className="flex justify-end">
        <Button
          ref={createButton}
          size="sm"
          variant="outline"
          onClick={() => open({ kind: "group" })}
        >
          <Plus aria-hidden className="size-4" />
          {t("newGroup")}
        </Button>
      </div>
      {groups.length === 0 && <p className="text-ui-sm text-foreground-subtle">{t("emptyTree")}</p>}
      <PromptLibraryTree
        groups={groups}
        showGroupScope={Boolean(project)}
        actions={{
          addPrompt: (group) => open({ kind: "prompt", group }),
          editGroup: (group) => open({ kind: "group", group }),
          editPrompt: (group, prompt) => open({ kind: "prompt", group, prompt }),
          preview: (prompt) => open({ kind: "preview", prompt }),
        }}
      />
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
            className="flex flex-col overflow-hidden sm:max-w-xl"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (launcher.current?.isConnected ? launcher.current : createButton.current)?.focus();
            }}
          >
            <DialogHeader className="pe-10">
              <DialogTitle>
                {editor.kind === "group"
                  ? t(editor.group ? "editGroup" : "newGroup")
                  : editor.kind === "preview"
                    ? editor.prompt.title
                    : t(editor.prompt ? "editPrompt" : "new")}
              </DialogTitle>
            </DialogHeader>
            <DialogBody className="space-y-3">
              {editor.kind === "group" && (
                <GroupEditor
                  group={editor.group}
                  project={project}
                  pending={pending}
                  mutate={mutate}
                  close={close}
                />
              )}
              {editor.kind === "prompt" && (
                <PromptEntryEditor
                  group={editor.group}
                  prompt={editor.prompt}
                  groups={groups.filter((group) => group.project === editor.group.project)}
                  onDone={close}
                  project={project}
                  plans={library.plans.filter((plan) => plan.promptId === editor.prompt?.id)}
                  modelService={modelService}
                  mutate={mutate}
                  pending={pending}
                />
              )}
              {editor.kind === "preview" && (
                <pre className="whitespace-pre-wrap break-words text-ui-sm font-mono">
                  {editor.prompt.versions.at(-1)?.content}
                </pre>
              )}
              {error && (
                <p role="alert" className="break-words text-ui-sm text-destructive">
                  {error}
                </p>
              )}
            </DialogBody>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
