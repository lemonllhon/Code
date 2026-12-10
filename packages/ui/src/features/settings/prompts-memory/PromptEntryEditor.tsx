import { useId, useState } from "react";
import type { IModelSelectionService } from "@lcode/services";
import {
  promptGroupKey,
  type PromptEntry,
  type PromptGroup,
  type PromptLibraryChange,
  type PromptPlan,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { DialogBody, DialogFooter } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PromptModelBindings, type PromptBindingProject } from "./PromptModelBindings.js";
import { PromptDeleteButton } from "./PromptDeleteButton.js";
import { PromptSelect } from "./PromptSelect.js";
import { PromptVersions } from "./PromptVersions.js";

export function PromptEntryEditor({
  prompt,
  projects,
  group,
  groups,
  onClose,
  plans,
  modelService,
  mutate,
  pending,
  error,
}: {
  prompt?: PromptEntry;
  projects: PromptBindingProject[];
  group: PromptGroup;
  groups: PromptGroup[];
  onClose(): void;
  plans: PromptPlan[];
  modelService?: IModelSelectionService;
  mutate(change: PromptLibraryChange): Promise<boolean>;
  pending: boolean;
  error: string;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const formId = useId();
  const [titleOverride, setTitle] = useState<string>();
  const [groupOverride, setGroupKey] = useState<string>();
  const [draftOverride, setDraft] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [visitedTabs, setVisitedTabs] = useState<string[]>([]);
  const savedGroupKey = promptGroupKey(prompt ?? group);
  const title = titleOverride ?? prompt?.title ?? "";
  const groupKey = groupOverride ?? savedGroupKey;
  const draft = draftOverride ?? prompt?.versions.at(-1)?.content ?? "";
  const nextGroup = groups.find((item) => promptGroupKey(item) === groupKey);
  const changed =
    !prompt ||
    prompt.title !== title ||
    groupKey !== savedGroupKey ||
    prompt.versions.at(-1)?.content !== draft;
  const canSave = changed && !pending && title.trim() && draft.trim() && nextGroup;

  return (
    <Tabs
      defaultValue="content"
      className="min-h-0 flex-1"
      onValueChange={(value) => {
        if (value !== "content" && !visitedTabs.includes(value)) {
          setVisitedTabs([...visitedTabs, value]);
        }
      }}
    >
      <div className="shrink-0 border-b border-border px-4 sm:px-6">
        <TabsList
          variant="line"
          className="max-w-full flex-wrap justify-start gap-x-3 gap-y-1 p-0 pb-1"
        >
          <TabsTrigger value="content" disabled={pending}>
            {t("contentTab")}
          </TabsTrigger>
          <TabsTrigger value="versions" disabled={!prompt || pending}>
            {t("versions")}
          </TabsTrigger>
          <TabsTrigger value="bindings" disabled={!prompt || pending}>
            {t("plans")}
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="content" className="min-h-0 flex-col data-[state=active]:flex">
        <DialogBody className="px-4 py-4 sm:px-6">
          <form
            id={formId}
            className="flex min-h-full flex-col gap-4"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canSave) return;
              if (
                await mutate({
                  kind: "savePrompt",
                  id: prompt?.id,
                  title: title.trim(),
                  folders: nextGroup.folders,
                  content: draft,
                  project: nextGroup.project,
                })
              ) {
                setTitle(undefined);
                setGroupKey(undefined);
                setDraft(undefined);
                setSaved(true);
              }
            }}
          >
            <div className="grid gap-3 min-[360px]:grid-cols-2">
              <label className="grid gap-1.5 text-ui-sm font-medium">
                {t("titleLabel")}
                <Input
                  size="lg"
                  className="min-h-9"
                  required
                  disabled={pending}
                  value={title}
                  maxLength={160}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <PromptSelect
                label={t("group")}
                value={groupKey}
                disabled={pending}
                onChange={setGroupKey}
                options={groups.map((item) => ({
                  value: promptGroupKey(item),
                  label: item.folders.join(" / ") || t("ungrouped"),
                }))}
              />
            </div>
            <label className="flex flex-1 flex-col gap-1.5 text-ui-sm font-medium">
              {t("content")}
              <Textarea
                value={draft}
                disabled={pending}
                maxLength={32768}
                className="min-h-32 flex-1 field-sizing-fixed rounded-lg font-mono font-normal"
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
          </form>
        </DialogBody>
        <DialogFooter className="flex-row flex-wrap items-center justify-end border-t border-border px-4 py-3 sm:px-6">
          {prompt && (
            <PromptDeleteButton
              title={intl.formatMessage(
                { id: "settings.prompts.deletePromptTitle" },
                { name: prompt.title },
              )}
              description={t("confirmArchive")}
              action={t("deletePrompt")}
              pending={pending}
              error={error}
              remove={async () => {
                const removed = await mutate({ kind: "archivePrompt", id: prompt.id });
                if (removed) onClose();
                return removed;
              }}
            >
              <Button
                variant="ghost"
                size="sm"
                className="me-auto text-destructive"
                disabled={pending}
              >
                {t("deletePrompt")}
              </Button>
            </PromptDeleteButton>
          )}
          {saved && !changed && !pending && (
            <span role="status" className="text-ui-sm text-foreground-subtle">
              {t("saved")}
            </span>
          )}
          <Button form={formId} type="submit" size="sm" disabled={!canSave}>
            {t("savePrompt")}
          </Button>
        </DialogFooter>
      </TabsContent>
      {prompt && visitedTabs.includes("versions") && (
        <TabsContent
          value="versions"
          forceMount
          className="min-h-0 flex-col data-[state=active]:flex data-[state=inactive]:hidden"
        >
          <PromptVersions
            prompt={prompt}
            plans={plans}
            mutate={mutate}
            pending={pending}
            error={error}
          />
        </TabsContent>
      )}
      {prompt && visitedTabs.includes("bindings") && (
        <TabsContent
          value="bindings"
          forceMount
          className="min-h-0 flex-col data-[state=active]:flex data-[state=inactive]:hidden"
        >
          <PromptModelBindings
            prompt={prompt}
            projects={projects}
            plans={plans}
            modelService={modelService}
            mutate={mutate}
            pending={pending}
          />
        </TabsContent>
      )}
    </Tabs>
  );
}
