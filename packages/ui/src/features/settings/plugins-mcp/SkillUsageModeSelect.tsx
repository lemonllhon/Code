import { SKILL_USAGE_MODES, skillUsageModeSchema, type SkillUsageMode } from "@lcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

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
        className="rounded-lg"
        aria-label={intl.formatMessage({ id: "settings.skills.mode.label" }, { name })}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {SKILL_USAGE_MODES.map((value) => (
          <SelectItem key={value} value={value}>
            {intl.formatMessage({ id: `settings.skills.mode.${value}` })}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
