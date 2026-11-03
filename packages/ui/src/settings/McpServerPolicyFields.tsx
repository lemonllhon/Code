import { McpToolApprovalsEditor } from "./McpToolApprovalsEditor.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import type { FormState } from "./mcpSettingsShared.js";

export function McpServerPolicyFields({
  form,
  update,
  toolNames,
  allowToolGrants,
}: {
  form: FormState;
  toolNames?: readonly string[];
  allowToolGrants: boolean;
  update: (patch: Partial<FormState>) => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <>
      {(
        [
          ["timeoutMs", "60000"],
          ["startupTimeoutMs", "10000"],
        ] as const
      ).map(([key, placeholder]) => (
        <label
          key={key}
          className="block w-full space-y-1.5 text-ui-base font-medium text-foreground-subtle md:w-48"
        >
          <span>{intl.formatMessage({ id: `settings.mcp.form.${key}` })}</span>
          <Input
            size="lg"
            type="number"
            min={1}
            inputMode="numeric"
            placeholder={placeholder}
            value={form[key]}
            onChange={(event) => update({ [key]: event.target.value })}
          />
        </label>
      ))}
      {(["enabledTools", "disabledTools"] as const).map((key) => (
        <label
          key={key}
          className="block w-full space-y-1.5 text-ui-base font-medium text-foreground-subtle"
        >
          <span>{intl.formatMessage({ id: `settings.mcp.form.${key}` })}</span>
          <Input
            size="lg"
            placeholder={intl.formatMessage({ id: "settings.mcp.form.toolNamesPlaceholder" })}
            value={form[key]}
            onChange={(event) => update({ [key]: event.target.value })}
          />
        </label>
      ))}
      <McpToolApprovalsEditor
        names={toolNames}
        value={form.toolApprovals}
        allowToolGrants={allowToolGrants}
        onChange={(toolApprovals) => update({ toolApprovals })}
      />
    </>
  );
}
