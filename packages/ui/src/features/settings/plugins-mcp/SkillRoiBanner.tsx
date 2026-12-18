import { useState } from "react";
import { Sparkles } from "lucide-react";
import type { SkillSummary, SkillUsageMode } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function SkillRoiBadge({ skill }: { skill: SkillSummary }) {
  const { intl } = useLCodeIntl();
  const roi = skill.roi;
  if (!roi) return null;
  if (roi.totalCalls > 0) {
    return (
      <SettingsStatusBadge tone="neutral" shape="pill" className="font-mono tabular-nums">
        {intl.formatMessage(
          { id: "settings.skills.roi.usedSummary" },
          { explicit: roi.explicitCalls, inferred: roi.inferredReadCalls },
        )}
      </SettingsStatusBadge>
    );
  }
  if (roi.isZeroUseAuto && roi.promptTokenCost > 0) {
    return (
      <SettingsStatusBadge tone="warning" shape="pill" className="font-mono tabular-nums">
        {intl.formatMessage(
          { id: "settings.skills.roi.zeroUseTokenCost" },
          { tokens: roi.promptTokenCost },
        )}
      </SettingsStatusBadge>
    );
  }
  return null;
}

export function SkillRoiSummaryBanner({
  skills,
  disabled,
  onSetMode,
}: {
  skills: readonly SkillSummary[];
  disabled?: boolean;
  onSetMode: (skillId: string, mode: SkillUsageMode) => Promise<void>;
}) {
  const { intl, locale } = useLCodeIntl();
  const [busy, setBusy] = useState(false);

  const totalAutoTokens = skills.reduce((sum, s) => sum + (s.roi?.promptTokenCost ?? 0), 0);
  const idleAutoSkills = skills.filter((s) => s.roi?.isZeroUseAuto);
  if (totalAutoTokens <= 0) return null;

  const number = new Intl.NumberFormat(locale);
  const handleSwitchAll = async () => {
    if (busy || idleAutoSkills.length === 0) return;
    setBusy(true);
    try {
      for (const skill of idleAutoSkills) {
        await onSetMode(skill.id, "manual");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="skills-roi-banner"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-surface/50 px-3.5 py-2.5 text-ui-xs"
    >
      <div className="flex flex-wrap items-center gap-2 text-foreground-subtle">
        <Sparkles className="size-3.5 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        <span>
          {intl.formatMessage(
            { id: "settings.skills.roi.autoBudget" },
            { tokens: number.format(totalAutoTokens) },
          )}
        </span>
        {idleAutoSkills.length > 0 ? (
          <span className="font-medium text-warning">
            ·{" "}
            {intl.formatMessage(
              { id: "settings.skills.roi.idleAutoCount" },
              { count: idleAutoSkills.length },
            )}
          </span>
        ) : null}
      </div>
      {idleAutoSkills.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="skills-roi-switch-idle-manual"
          disabled={disabled || busy}
          onClick={() => void handleSwitchAll()}
        >
          {intl.formatMessage({
            id: busy ? "settings.skills.roi.switching" : "settings.skills.roi.switchIdleToManual",
          })}
        </Button>
      ) : null}
    </div>
  );
}
