import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { GitHistoryController } from "@/features/git/hooks/useGitHistory.js";
export function GitHistoryResetForm({ history }: { history: GitHistoryController }) {
  const [mode, setMode] = useState<"soft" | "mixed" | "hard">("soft");
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `git.history.${key}` });
  const disabled = !history.session.ready || history.session.pending;
  return (
    <div
      className="min-h-0 flex-1 space-y-2 overflow-auto px-3 py-2"
      data-testid="git-history-reset-form"
    >
      <div className="flex items-center gap-2">
        Reset
        <OptionSelect
          label={t("resetMode")}
          className="min-w-0 flex-1"
          disabled={disabled}
          value={mode}
          onChange={(value) => {
            setMode(value as typeof mode);
            history.cancel();
          }}
          options={["soft", "mixed", "hard"].map((value) => ({ value, label: value }))}
        />
      </div>
      <p className="text-ui-xs text-foreground-subtle">{t(`resetMode.${mode}`)}</p>
      <p className="text-ui-xs text-foreground-subtle">{t("resetBackup")}</p>
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            void history.prepareReset(mode);
          }}
        >
          {t("preview")}
        </Button>
      </div>
    </div>
  );
}
