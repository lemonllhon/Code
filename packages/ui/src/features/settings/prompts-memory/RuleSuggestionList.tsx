import { useEffect, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { RuleSuggestionAction, RuleSuggestionScope, RuleSuggestionView } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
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
        <section className="space-y-2 text-ui-sm">
          <h4 className="font-medium">{t("suggestRules")}</h4>
          {state.pending.map((item) => (
            <div key={item.id}>
              <p className="wrap-anywhere">
                {item.text} · {item.count}
              </p>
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
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void change({ type: "clear" })}
          >
            {t("clearRuleEvidence")}
          </Button>
        </section>
      )}
      {error && (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
