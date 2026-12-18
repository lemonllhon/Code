import { useState } from "react";
import { GitMerge } from "lucide-react";
import {
  DEFAULT_SKILL_CONFLICT_POLICY,
  SKILL_CONFLICT_STRATEGIES,
  detectSkillNameConflicts,
  normalizeSkillConflictPath,
  type SkillConflictPolicy,
  type SkillConflictStrategy,
  type SkillSummary,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const STRATEGY_LABEL_ID: Readonly<Record<SkillConflictStrategy, string>> = {
  "workspace-first": "settings.skills.conflict.strategyWorkspaceFirst",
  "user-first": "settings.skills.conflict.strategyUserFirst",
  "plugin-first": "settings.skills.conflict.strategyPluginFirst",
};

export interface SkillConflictBannerProps {
  skills: readonly SkillSummary[];
  policy?: SkillConflictPolicy;
  onSavePolicy?: (next: SkillConflictPolicy) => Promise<void>;
}

export function SkillConflictBanner({
  skills,
  policy = DEFAULT_SKILL_CONFLICT_POLICY,
  onSavePolicy,
}: SkillConflictBannerProps) {
  const { intl } = useLCodeIntl();
  const [busy, setBusy] = useState(false);

  const conflicts = detectSkillNameConflicts(skills, policy);
  if (conflicts.length === 0) return null;

  const updatePolicy = async (next: SkillConflictPolicy) => {
    if (!onSavePolicy || busy) return;
    setBusy(true);
    try {
      await onSavePolicy(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="skills-conflict-banner"
      className="space-y-2.5 rounded-xl border border-warning/40 bg-warning/5 px-3.5 py-3 text-ui-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-foreground">
          <GitMerge className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span>
            {intl.formatMessage(
              { id: "settings.skills.conflict.title" },
              { count: conflicts.length },
            )}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-foreground-subtle">
            {intl.formatMessage({ id: "settings.skills.conflict.strategyLabel" })}
          </span>
          <select
            aria-label={intl.formatMessage({ id: "settings.skills.conflict.strategyLabel" })}
            value={policy.strategy}
            disabled={!onSavePolicy || busy}
            onChange={(event) => {
              const strategy = event.target.value as SkillConflictStrategy;
              void updatePolicy({ ...policy, strategy });
            }}
            className="h-7 rounded-md border border-border bg-background px-2 text-ui-xs text-foreground outline-none focus:border-primary"
            data-testid="skills-conflict-strategy-select"
          >
            {SKILL_CONFLICT_STRATEGIES.map((strategy) => (
              <option key={strategy} value={strategy}>
                {intl.formatMessage({ id: STRATEGY_LABEL_ID[strategy] })}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-2">
        {conflicts.map((group) => {
          const winnerNorm = normalizeSkillConflictPath(group.winnerPath);
          return (
            <div
              key={group.nameKey}
              className="rounded-lg border border-border/60 bg-background/80 p-2"
              data-testid={`skill-conflict-group-${group.nameKey}`}
            >
              <div className="mb-1.5 font-mono font-medium text-foreground">
                {group.displayName}
              </div>
              <div className="space-y-1">
                {group.candidates.map((candidate) => {
                  const isWinner = normalizeSkillConflictPath(candidate.path) === winnerNorm;
                  return (
                    <div
                      key={candidate.path}
                      className="flex flex-wrap items-center justify-between gap-2 text-ui-xs"
                    >
                      <div className="min-w-0 flex-1 truncate text-foreground-subtle">
                        <span className="mr-1.5 rounded bg-surface px-1 py-0.5 uppercase">
                          {candidate.scope}
                        </span>
                        <span className="font-mono">{candidate.path}</span>
                      </div>
                      {isWinner ? (
                        <SettingsStatusBadge tone="success" shape="pill">
                          {intl.formatMessage({ id: "settings.skills.conflict.winnerBadge" })}
                        </SettingsStatusBadge>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-ui-xs"
                          disabled={!onSavePolicy || busy}
                          onClick={() =>
                            void updatePolicy({
                              ...policy,
                              preferredPaths: {
                                ...policy.preferredPaths,
                                [group.nameKey]: candidate.path,
                              },
                            })
                          }
                        >
                          {intl.formatMessage({ id: "settings.skills.conflict.pinWinner" })}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
