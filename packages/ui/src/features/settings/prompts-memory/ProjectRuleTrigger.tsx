import { ChevronRight, FileText, Folder, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { DialogTrigger } from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
export function ProjectRuleTrigger({
  primary,
  primaryMember,
  label,
  device,
  path,
  previewPath,
  status,
}: {
  primary: boolean;
  primaryMember?: boolean;
  label: string;
  device: string;
  path: string;
  previewPath?: string;
  status?: string;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  return primary ? (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-xl border border-card-border bg-card px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-foreground-subtle">
          <FileText aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 space-y-0.5">
          <p className="truncate text-ui-sm font-semibold" title={label}>
            {label}
          </p>
          <p className="wrap-anywhere font-mono text-ui-xs text-foreground-subtle">
            {previewPath ?? path}
          </p>
          <p className="text-ui-xs text-foreground-subtle">
            {device}
            {status && <> · {t(`ruleStatus.${status}`)}</>}
          </p>
        </div>
      </div>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="ms-auto shrink-0">
          {t("rulesFile")}
        </Button>
      </DialogTrigger>
    </div>
  ) : (
    <DialogTrigger asChild>
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-foreground-subtle">
          <Folder aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="truncate text-ui-sm font-medium" title={label}>
              {label}
            </span>
            {primaryMember && (
              <span className="text-ui-xs text-foreground-subtle">{t("primaryRuleMember")}</span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-foreground-subtle">
            <Monitor aria-hidden className="hidden size-3 shrink-0 sm:block" />
            <span className="max-w-24 truncate sm:max-w-36" title={device}>
              {device}
            </span>
            <span aria-hidden>·</span>
            <span className="truncate font-mono" title={path}>
              {path}
            </span>
          </span>
        </span>
        <span className="sr-only sm:not-sr-only sm:text-ui-xs sm:text-foreground-subtle">
          {t("rulesFile")}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-foreground-subtle rtl:rotate-180"
        />
      </button>
    </DialogTrigger>
  );
}
