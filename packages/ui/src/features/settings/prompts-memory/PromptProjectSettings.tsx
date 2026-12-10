import { useState } from "react";
import {
  getProjectPromptFallback,
  listPromptGroups,
  promptGroupKey,
  type ProjectPromptFallback,
  type PromptLibrary,
  type PromptLibraryChange,
} from "@lcode/shared";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PromptSelect } from "./PromptSelect.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";

function fallbackKey(fallback: ProjectPromptFallback): string {
  if (fallback.kind === "none") return "";
  if (fallback.kind === "prompt") return `prompt:${fallback.promptId}`;
  return `group:${promptGroupKey(fallback)}`;
}

export function PromptProjectSettings({
  library,
  project,
  change,
}: {
  library: PromptLibrary;
  project: string;
  change(update: PromptLibraryChange): Promise<PromptLibrary>;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const options: Array<{ fallback: ProjectPromptFallback; label: string }> = [
    { fallback: { kind: "none" }, label: t("baseOnly") },
  ];
  for (const group of listPromptGroups(library, project)) {
    const name = group.folders.join(" / ") || t("ungrouped");
    for (const prompt of group.prompts) {
      options.push({
        fallback: { kind: "prompt", promptId: prompt.id },
        label: `${t("projectDefault")} · ${name} / ${prompt.title}`,
      });
    }
    options.push({
      fallback: { kind: "group", folders: group.folders, project: group.project },
      label: `${t("groupDefaultOption")} · ${name}${group.defaultPromptId ? "" : ` (${t("noGroupDefault")})`}`,
    });
  }

  async function save(update: PromptLibraryChange) {
    setPending(true);
    setError("");
    try {
      await change(update);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsGroupCard>
      <SettingsRow
        label={t("projectFallback")}
        description={t("fallbackHint")}
        controlLayout="wide"
        control={
          <PromptSelect
            label={t("projectFallback")}
            hideLabel
            value={fallbackKey(getProjectPromptFallback(library, project))}
            disabled={pending}
            onChange={(value) => {
              const option = options.find(({ fallback }) => fallbackKey(fallback) === value);
              if (option)
                void save({ kind: "setProjectPromptFallback", project, fallback: option.fallback });
            }}
            options={options.map(({ fallback, label }) => ({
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
              void save({ kind: "setProjectPromptAutoApply", project, enabled })
            }
          />
        }
      />
      {error && (
        <p role="alert" className="px-4 py-2 text-ui-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsGroupCard>
  );
}
