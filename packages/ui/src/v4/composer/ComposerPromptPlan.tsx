import { useState } from "react";
import type { InstructionFile, PromptRunInstruction } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PromptSelect } from "@/settings/PromptEntryEditor.js";

export function ComposerPromptPlan({
  plans,
  selected,
  placementError,
  select,
  openSettings,
  applyRunning,
  readRuleSources,
}: {
  plans: Array<{ instruction: PromptRunInstruction; isDefault: boolean }>;
  selected: string;
  placementError: boolean;
  select(id: string): void;
  openSettings(promptId?: string): void;
  applyRunning?: () => void;
  readRuleSources(): Promise<InstructionFile[]>;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const current = plans.find((item) => item.instruction.planId === selected)?.instruction;
  const [sources, setSources] = useState<InstructionFile[]>();
  const [sourceError, setSourceError] = useState(false);
  if (plans.length === 0 && !selected && !applyRunning) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2 py-1">
      <PromptSelect
        label={t("choosePlan")}
        value={selected}
        onChange={select}
        options={[
          { value: "", label: t("baseOnly") },
          ...(selected && !current
            ? [{ value: selected, label: t("modelUnavailable"), disabled: true }]
            : []),
          ...plans.map(({ instruction, isDefault }) => ({
            value: instruction.planId,
            label: `${instruction.title} · ${instruction.selection.modelId}${isDefault ? ` · ${t("default")}` : ""}`,
          })),
        ]}
      />
      <Button size="sm" variant="ghost" onClick={() => openSettings(current?.promptId)}>
        {t("settings")}
      </Button>
      {applyRunning && (
        <Button size="sm" variant="outline" onClick={applyRunning} disabled={placementError}>
          {t("applyRunning")}
        </Button>
      )}
      {placementError && (
        <p role="alert" className="w-full text-ui-sm text-destructive">
          {t("modelUnavailable")}
        </p>
      )}
      <details
        className="min-w-0 self-center text-ui-sm text-foreground-subtle"
        onToggle={(event) => {
          if (!event.currentTarget.open) return;
          setSourceError(false);
          void Promise.resolve()
            .then(readRuleSources)
            .then(setSources, () => setSourceError(true));
        }}
      >
        <summary>{t("sources")}</summary>
        {sourceError && <p role="alert">{t("offline")}</p>}
        {sources?.map((file) => (
          <p key={file.path} className="break-all font-mono">
            {file.path}
            {file.revision === null ? ` · ${t("noFile")}` : ""}
          </p>
        ))}
        {current && (
          <>
            <p>
              {intl.formatMessage({ id: "settings.prompts.version" }, { version: current.version })}
            </p>
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words font-mono">
              {current.content}
            </pre>
          </>
        )}
      </details>
    </div>
  );
}
