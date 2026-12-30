import { useId } from "react";
import { SKILL_USAGE_MODES, skillUsageModeSchema, type SkillUsageMode } from "@lcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function SkillUsageModeOptions({
  modes = SKILL_USAGE_MODES,
  align = "end",
}: {
  modes?: readonly SkillUsageMode[];
  align?: "start" | "end";
}) {
  const { intl } = useLCodeIntl();
  const id = useId();
  return (
    <SelectContent align={align} position="popper" className="w-72" collisionPadding={10}>
      {modes.map((value) => {
        const label = intl.formatMessage({ id: "settings.skills.mode." + value });
        const hintId = id + "-" + value;
        return (
          <SelectItem
            key={value}
            value={value}
            textValue={label}
            aria-describedby={hintId}
            className="py-1.5 pointer-coarse:min-h-11"
          >
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium">{label}</span>
              <span id={hintId} aria-hidden="true" className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.skills.mode.hint." + value })}
              </span>
            </span>
          </SelectItem>
        );
      })}
    </SelectContent>
  );
}

export function SkillUsageModeSelect({
  name,
  mode,
  disabled,
  onChange,
}: {
  name: string;
  mode: SkillUsageMode;
  disabled?: boolean;
  onChange: (mode: SkillUsageMode) => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Select
      value={mode}
      disabled={disabled}
      onValueChange={(value) => onChange(skillUsageModeSchema.parse(value))}
    >
      <SelectTrigger
        size="sm"
        className="rounded-lg pointer-coarse:min-h-10"
        aria-label={intl.formatMessage({ id: "settings.skills.mode.label" }, { name })}
      >
        <SelectValue>{intl.formatMessage({ id: "settings.skills.mode." + mode })}</SelectValue>
      </SelectTrigger>
      <SkillUsageModeOptions />
    </Select>
  );
}
