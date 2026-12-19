import type { ReactNode } from "react";
import { Switch } from "@/components/ui/switch.js";
import { Label } from "@/components/ui/label.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function WorkflowRunActorOverridesField({
  count,
  checked,
  children,
  showImpact,
  disabled,
  onCheckedChange,
}: {
  count: number;
  checked: boolean;
  children?: ReactNode;
  showImpact?: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  if (!count && !children && !showImpact) return null;
  const switchId = "workflow-run-clear-actor-overrides";
  return (
    <fieldset
      className="space-y-2 rounded-lg border border-border bg-surface px-2.5 py-2"
      data-testid="workflow-run-settings-actor-overrides"
      disabled={disabled}
    >
      <legend className="px-1 text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "chat.permission.workflow.actorModels" })}
      </legend>
      {count > 0 ? (
        <>
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage(
              { id: "chat.toolCall.workflow.run.settings.actorOverrides.notice" },
              { count },
            )}
          </p>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <Label className="cursor-pointer text-ui-sm text-foreground" htmlFor={switchId}>
              {intl.formatMessage({
                id: "chat.toolCall.workflow.run.settings.actorOverrides.clear",
              })}
            </Label>
            <Switch
              checked={checked}
              data-testid="workflow-run-settings-clear-actor-overrides"
              disabled={disabled}
              id={switchId}
              onCheckedChange={onCheckedChange}
            />
          </div>
        </>
      ) : null}
      {!checked ? children : null}
      {showImpact ? (
        <p
          role="status"
          className="text-ui-xs text-foreground-subtle"
          data-testid="workflow-run-settings-actor-impact"
        >
          {intl.formatMessage({ id: "chat.toolCall.workflow.run.settings.actorImpact" })}
        </p>
      ) : null}
    </fieldset>
  );
}
