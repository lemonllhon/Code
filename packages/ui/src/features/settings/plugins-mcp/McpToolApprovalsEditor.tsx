import type { McpToolApproval, McpToolApprovals } from "@lcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function McpToolApprovalsEditor({
  names,
  value,
  allowToolGrants,
  onChange,
}: {
  names?: readonly string[];
  value: McpToolApprovals;
  allowToolGrants: boolean;
  onChange: (value: McpToolApprovals) => void;
}) {
  const { intl } = useLCodeIntl();
  const tools = [...new Set([...(names ?? []), ...Object.keys(value)])].sort();
  const modes = allowToolGrants ? ["inherit", "allow", "ask", "deny"] : ["inherit", "ask", "deny"];
  return (
    <fieldset className="w-full min-w-0 space-y-2">
      <legend className="text-ui-base font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.approval.title" })}
      </legend>
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.approval.overrideHint" })}
      </p>
      {!allowToolGrants ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.mcp.approval.workspaceHint" })}
        </p>
      ) : null}
      {tools.length ? (
        <div className="max-h-64 space-y-2 overflow-y-auto">
          {tools.map((name) => {
            const configured = Object.hasOwn(value, name) ? value[name] : undefined;
            return (
              <div
                key={name}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
              >
                <span className="break-all text-ui-sm">{name}</span>
                <Select
                  value={configured && modes.includes(configured) ? configured : "inherit"}
                  onValueChange={(mode) => {
                    if (mode !== "inherit") {
                      onChange({ ...value, [name]: mode as McpToolApproval });
                      return;
                    }
                    const next = { ...value };
                    delete next[name];
                    onChange(next);
                  }}
                >
                  <SelectTrigger
                    aria-label={intl.formatMessage(
                      { id: "settings.mcp.approval.toolLabel" },
                      { tool: name },
                    )}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {modes.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {intl.formatMessage({ id: `settings.mcp.approval.${mode}` })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.mcp.approval.empty" })}
        </p>
      )}
    </fieldset>
  );
}
