import { Switch } from "@/components/ui/switch.js";
import { Label } from "@/components/ui/label.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function WorkflowRunActorOverridesField({
  checked,
  count,
  disabled,
  onCheckedChange,
}: {
  checked: boolean;
  count: number;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  if (count <= 0) return null;

  const switchId = "workflow-run-clear-actor-overrides";
  return (
    <div
      className="space-y-2 rounded-lg border border-border bg-surface px-2.5 py-2"
      data-testid="workflow-run-settings-actor-overrides"
    >
      <p className="text-ui-xs text-foreground-subtle">
        {intl.formatMessage(
          { id: "chat.toolCall.workflow.run.settings.actorOverrides.notice" },
          { count },
        )}
      </p>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <Label className="cursor-pointer text-ui-sm text-foreground" htmlFor={switchId}>
          {intl.formatMessage({ id: "chat.toolCall.workflow.run.settings.actorOverrides.clear" })}
        </Label>
        <Switch
          checked={checked}
          data-testid="workflow-run-settings-clear-actor-overrides"
          disabled={disabled}
          id={switchId}
          onCheckedChange={onCheckedChange}
        />
      </div>
    </div>
  );
}
