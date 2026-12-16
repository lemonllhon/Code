import type { ModelPlanMutation, ModelPlanState, ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
export type Choice = {
  label: string;
  selection: ModelSelection;
  reasoningLevel: readonly string[];
  speed: readonly string[];
};
export type PlanProps = {
  state: ModelPlanState;
  onChange: (change: ModelPlanMutation) => Promise<void>;
};
export const selectStyle =
  "min-w-0 max-w-full rounded-md border bg-background px-2 py-1.5 text-ui-sm";
export function usePlanLabels() {
  const { intl } = useLCodeIntl();
  return (key: string) => intl.formatMessage({ id: "settings.plans." + key });
}
function findChoice(choices: Choice[], value: ModelSelection) {
  return choices.find(
    (choice) =>
      choice.selection.modelId === value.modelId &&
      choice.selection.providerId === value.providerId,
  );
}
export function validChoice(choices: Choice[], value: ModelSelection) {
  const choice = findChoice(choices, value);
  return (
    choice &&
    choice.reasoningLevel.includes(value.options?.reasoningLevel ?? "") &&
    (choice.speed.length
      ? choice.speed.includes(value.options?.speed ?? "")
      : !value.options?.speed)
  );
}
export function Tier({
  tier,
  value,
  choices,
  update,
}: {
  tier: string;
  value?: ModelSelection;
  choices: Choice[];
  update: (value?: ModelSelection) => void;
}) {
  const t = usePlanLabels();
  const choice = value && findChoice(choices, value);
  return (
    <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="mb-1 text-ui-sm font-medium">{t(tier)}</legend>
      <select
        aria-label={t(tier)}
        className={selectStyle + " flex-1 basis-48"}
        value={choice ? choices.indexOf(choice) + 1 : value ? "missing" : ""}
        onChange={(e) =>
          update(e.target.value ? choices[Number(e.target.value) - 1]?.selection : undefined)
        }
      >
        {value && !choice && (
          <option disabled value="missing">
            {value.providerId} / {value.modelId} · {t("missing")}
          </option>
        )}
        {
          <option disabled={tier !== "fallback"} value="">
            {tier === "fallback" ? t("off") : t("choose")}
          </option>
        }
        {choices.map((item, i) => (
          <option key={i} value={i + 1}>
            {item.label}
          </option>
        ))}
      </select>
      {choice && value?.options?.speed && !choice.speed.length && (
        <Button variant="outline" size="sm" onClick={() => update(choice.selection)}>
          {t("resetOptions")}
        </Button>
      )}
      {choice &&
        value &&
        (["reasoningLevel", "speed"] as const).map(
          (key) =>
            choice[key].length > 0 && (
              <label key={key} className="flex items-center gap-2 text-ui-xs">
                {t(key)}
                <select
                  className={selectStyle}
                  value={value.options?.[key] ?? ""}
                  onChange={(e) =>
                    update({ ...value, options: { ...value.options, [key]: e.target.value } })
                  }
                >
                  {!choice[key].includes(value.options?.[key] ?? "") && (
                    <option disabled value={value.options?.[key] ?? ""}>
                      {t("missing")}
                    </option>
                  )}
                  {choice[key].map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
            ),
        )}
    </fieldset>
  );
}
