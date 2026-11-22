import { useState } from "react";
import type { PromptLibraryChange } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PromptDeleteButton } from "./PromptDeleteButton.js";
import type { PromptTreeGroup } from "./PromptLibraryTree.js";
import { PromptSelect } from "./PromptSelect.js";

export function PromptGroupEditor({
  group,
  project,
  pending,
  mutate,
  close,
  error,
}: {
  group?: PromptTreeGroup;
  project: string;
  pending: boolean;
  mutate(change: PromptLibraryChange): Promise<boolean>;
  close(): void;
  error: string;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [name, setName] = useState(group?.folders.join(" / ") ?? "");
  const [defaultPromptId, setDefaultPromptId] = useState(group?.defaultPromptId ?? "");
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
      <div className="flex flex-wrap justify-end gap-2">
        {group && (
          <PromptDeleteButton
            title={intl.formatMessage(
              { id: "settings.prompts.deleteGroupTitle" },
              { name: group.folders.join(" / ") || t("ungrouped") },
            )}
            description={intl.formatMessage(
              { id: "settings.prompts.confirmGroupDeletion" },
              { count: group.prompts.length },
            )}
            action={t("deleteGroup")}
            pending={pending}
            error={error}
            remove={async () => {
              const removed = await mutate({
                kind: "deleteGroup",
                project: group.project,
                folders: group.folders,
              });
              if (removed) close();
              return removed;
            }}
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="me-auto text-destructive"
              disabled={pending}
            >
              {t("deleteGroup")}
            </Button>
          </PromptDeleteButton>
        )}
        <Button type="submit" size="sm" disabled={pending || !name.trim()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
      </div>
    </form>
  );
}
