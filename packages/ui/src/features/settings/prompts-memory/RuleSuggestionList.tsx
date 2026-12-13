import { useEffect, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { RuleSuggestionAction, RuleSuggestionScope, RuleSuggestionView } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
export function RuleSuggestionList({
  service,
  scope,
  onReview,
}: {
  service: IFileService;
  scope: RuleSuggestionScope;
  onReview: (item: RuleSuggestionView["pending"][number]) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [state, setState] = useState<RuleSuggestionView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { directory, workspaceIdentity, projectId, deviceId } = scope;
  useEffect(() => {
    let active = true;
    setState(undefined);
    setError("");
    void service.readRuleSuggestions?.({ directory, workspaceIdentity, projectId, deviceId }).then(
      (view) => {
        if (active) setState(view);
      },
      (e) => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [directory, projectId, workspaceIdentity, service, deviceId]);
  async function change(action: RuleSuggestionAction) {
    if (!service.changeRuleSuggestions || busy) return;
    setBusy(true);
    try {
      setState(await service.changeRuleSuggestions(scope, action));
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {state && (
        <section className="space-y-3 rounded-lg border border-border/80 bg-surface/45 p-3 text-ui-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-medium text-foreground">{t("suggestRules")}</h4>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void change({ type: "clear" })}
            >
              {t("clearRuleEvidence")}
            </Button>
          </div>
          {state.pending.length ? (
            <div className="space-y-2">
              {state.pending.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-card px-3 py-2"
                >
                  <p className="min-w-0 flex-1 wrap-anywhere text-foreground">
                    {item.text}{" "}
                    <span className="tabular-nums text-foreground-subtle">· {item.count}</span>
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => onReview(item)}>
                      {t("reviewRule")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void change({ type: "dismiss", id: item.id })}
                    >
                      {t("dismissRule")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      )}
      {error && (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {error}
        </SettingsNotice>
      )}
    </>
  );
}
