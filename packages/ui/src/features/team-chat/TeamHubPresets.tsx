import { ArrowUpRight, Bug, FileText, Layers } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export type TeamHubPresetId = "fullstack" | "debug" | "content";

export function TeamHubPresets({
  creating,
  onLaunchPreset,
}: {
  creating: boolean;
  onLaunchPreset: (preset: TeamHubPresetId) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-semibold text-foreground-muted">
        {t("teamChat.hub.presetsTitle")}
      </h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {(
          [
            {
              id: "fullstack",
              icon: Layers,
              iconTone:
                "bg-emerald-500/12 text-emerald-700 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300",
              title: t("teamChat.hub.presetFullstackTitle"),
              desc: t("teamChat.hub.presetFullstackDesc"),
            },
            {
              id: "debug",
              icon: Bug,
              iconTone:
                "bg-amber-500/14 text-amber-800 ring-amber-600/20 dark:bg-amber-400/15 dark:text-amber-300",
              title: t("teamChat.hub.presetDebugTitle"),
              desc: t("teamChat.hub.presetDebugDesc"),
            },
            {
              id: "content",
              icon: FileText,
              iconTone:
                "bg-sky-500/12 text-sky-700 ring-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300",
              title: t("teamChat.hub.presetContentTitle"),
              desc: t("teamChat.hub.presetContentDesc"),
            },
          ] as const
        ).map((preset) => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={creating}
              data-testid={`team-preset-${preset.id}`}
              onClick={() => onLaunchPreset(preset.id)}
              className="group flex flex-col items-start gap-2.5 rounded-2xl border border-border/80 bg-surface-subtle/40 p-4 text-left transition-all hover:border-input-border-hover hover:bg-background/70 hover:shadow-xs disabled:opacity-50"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span
                  className={cn(
                    "inline-flex size-8 items-center justify-center rounded-lg ring-1 ring-inset",
                    preset.iconTone,
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.9} />
                </span>
                <ArrowUpRight className="size-4 text-foreground-subtlest transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-ui-sm font-semibold text-foreground">{preset.title}</span>
                <span className="text-ui-xs leading-relaxed text-foreground-muted">
                  {preset.desc}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
