import { useState } from "react";
import { X } from "lucide-react";
import type { PromptEntry, PromptLibraryChange, PromptPlan } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { DialogBody } from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PromptDeleteButton } from "./PromptDeleteButton.js";

export function PromptVersions({
  prompt,
  plans,
  mutate,
  pending,
  error,
}: {
  prompt: PromptEntry;
  plans: PromptPlan[];
  mutate(change: PromptLibraryChange): Promise<boolean>;
  pending: boolean;
  error: string;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [selected, setSelected] = useState<number>();
  const latest = prompt.versions.at(-1);
  const current = prompt.versions.find((item) => item.version === selected) ?? latest;
  return (
    <DialogBody className="flex flex-col gap-3 px-4 py-4 sm:px-6">
      {prompt.versions.length === 1 && (
        <p className="text-ui-sm text-foreground-subtle">{t("keepOneVersion")}</p>
      )}
      <div className="grid min-w-0 gap-3 sm:min-h-0 sm:flex-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <ul className="max-h-40 self-start divide-y divide-border overflow-auto rounded-xl border border-card-border bg-card sm:max-h-72">
          {[...prompt.versions].reverse().map(({ version }) => {
            const count = plans.filter((plan) => plan.version === version).length;
            const label = intl.formatMessage({ id: "settings.prompts.version" }, { version });
            const bindingImpact = count
              ? intl.formatMessage(
                  {
                    id:
                      count === 1
                        ? "settings.prompts.deleteVersionBinding"
                        : "settings.prompts.deleteVersionBindings",
                  },
                  { count },
                )
              : "";
            return (
              <li key={version} className="flex min-w-0 items-center gap-1 p-1">
                <Button
                  size="sm"
                  variant={current?.version === version ? "secondary" : "ghost"}
                  aria-pressed={current?.version === version}
                  aria-label={label}
                  onClick={() => setSelected(version)}
                  className="min-w-0 flex-1 justify-start px-2"
                >
                  <span className="truncate">{label}</span>
                  {version === latest?.version && (
                    <span className="text-ui-xs text-foreground-subtle">{t("latestVersion")}</span>
                  )}
                </Button>
                <PromptDeleteButton
                  title={intl.formatMessage(
                    { id: "settings.prompts.deleteVersionTitle" },
                    { version },
                  )}
                  description={[t("deleteVersionHint"), bindingImpact].filter(Boolean).join(" ")}
                  action={t("deleteVersion")}
                  pending={pending}
                  error={error}
                  remove={() => mutate({ kind: "deletePromptVersion", id: prompt.id, version })}
                >
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={intl.formatMessage(
                      { id: "settings.prompts.deleteVersionNamed" },
                      { version },
                    )}
                    disabled={pending || prompt.versions.length < 2}
                  >
                    <X aria-hidden className="size-4" />
                  </Button>
                </PromptDeleteButton>
              </li>
            );
          })}
        </ul>
        <pre
          data-testid="prompt-version-preview"
          className="min-h-32 max-h-72 min-w-0 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-xl border border-card-border bg-card p-3 text-ui-sm font-mono sm:min-h-0 sm:max-h-none"
        >
          {current?.content}
        </pre>
      </div>
    </DialogBody>
  );
}
