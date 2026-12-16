import type { AgentSummary } from "@lcode/shared";
import { Checkbox } from "@/components/ui/checkbox.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export function ProjectRoleMembers({
  available,
  effective,
  basic,
  showExtras,
  restricted,
  extras,
  label,
  onToggle,
}: {
  available: ReadonlyMap<string, AgentSummary>;
  effective: string[];
  basic: number;
  showExtras: boolean;
  restricted: ReadonlySet<string>;
  extras: ReadonlySet<string>;
  label: (name: string) => string;
  onToggle: (name: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string, values?: Record<string, number>) =>
    intl.formatMessage({ id: "settings.teams." + key }, values);
  return (
    <>
      {showExtras && (
        <div className="space-y-2">
          {![...available.keys()].some((name) => !restricted.has(name)) && !extras.size && (
            <p className="text-ui-sm text-foreground-subtle">{t("noIndividual")}</p>
          )}
          <div className="flex flex-wrap gap-3">
            {[...new Set([...available.keys(), ...extras])]
              .filter((name) => !restricted.has(name))
              .map((name) => (
                <label key={name} className="flex min-w-0 items-center gap-2 text-ui-sm">
                  <Checkbox
                    data-testid={"extra-role-" + name}
                    checked={extras.has(name)}
                    disabled={!available.get(name)?.enabled && !extras.has(name)}
                    onCheckedChange={() => onToggle(name)}
                  />
                  <span className="wrap-anywhere">
                    {label(name)}
                    {available.get(name)?.isolated ? " · " + t("isolated") : ""}
                    {!available.get(name)?.enabled ? t("inactive") : ""}
                  </span>
                </label>
              ))}
          </div>
        </div>
      )}
      <div
        data-testid="effective-roles"
        className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-border/80 bg-surface/40 px-3 py-2.5"
      >
        <span className="mr-1 text-ui-sm font-medium text-foreground">
          {t("counts", {
            specialists: effective.length,
            basic,
            total: effective.length + basic,
          })}
        </span>
        {effective.map((name) => {
          const agent = available.get(name);
          return (
            <span
              key={name}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-ui-xs text-foreground"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  agent?.color ? SUBAGENT_COLOR_CLASS[agent.color] : "bg-foreground-subtlest",
                )}
              />
              <span>{label(name)}</span>
            </span>
          );
        })}
      </div>
    </>
  );
}
