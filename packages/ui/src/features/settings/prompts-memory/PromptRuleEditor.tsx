import { useState } from "react";
import { FileText } from "lucide-react";
import type { IFileService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { usePromptRuleFile } from "@/features/settings/prompts-memory/hooks/usePromptRuleFile.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function PromptRuleEditor({ service }: { service: IFileService }) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const { file, error, loading, saving, save, reload } = usePromptRuleFile(service);
  const [draft, setDraft] = useState<string>();
  const content = draft ?? file?.content ?? "";

  return (
    <section
      className="min-w-0 rounded-xl border border-card-border bg-card"
      aria-label="AGENTS.md"
    >
      <header className="flex min-w-0 items-start gap-3 border-b border-border px-4 py-3">
        <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-subtle" />
        <div className="min-w-0 space-y-1">
          <h3 className="text-ui-base font-semibold font-mono">AGENTS.md</h3>
          <p className="text-ui-sm text-foreground-subtle">{t("personalRulesHint")}</p>
          {file && (
            <p className="wrap-anywhere text-ui-sm text-foreground-subtle font-mono">{file.path}</p>
          )}
        </div>
      </header>
      <div className="space-y-3 p-4">
        {file && (
          <>
            {file.revision === null && (
              <p className="text-ui-sm text-foreground-subtle">{t("noFile")}</p>
            )}
            <Textarea
              aria-label="AGENTS.md"
              className="h-72 min-h-56 field-sizing-fixed resize-y rounded-lg font-mono"
              value={content}
              maxLength={131072}
              onChange={(event) => setDraft(event.target.value)}
              disabled={saving}
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={saving || (file.revision !== null && file.content === content)}
                onClick={() => void save(content)}
              >
                {file.revision === null ? t("createRules") : t("saveRules")}
              </Button>
            </div>
          </>
        )}
        {loading && <SettingsEmptyState surface="inset" role="status" description={t("loading")} />}
        {error && (
          <SettingsNotice
            tone="destructive"
            surface="inset"
            role="alert"
            action={
              <Button size="sm" variant="outline" onClick={reload}>
                {t("reload")}
              </Button>
            }
          >
            {error}
          </SettingsNotice>
        )}
      </div>
    </section>
  );
}
