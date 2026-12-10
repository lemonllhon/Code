import { McpToolApprovalsEditor } from "./McpToolApprovalsEditor.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  hasValidMcpCredentialReferences,
  hasValidMcpVersionProbeTimeout,
  type FormState,
} from "./mcpSettingsShared.js";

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
  const approval = form.defaultToolsApprovalMode ?? "auto";
  const choices = [
    {
      key: "defaultApproval",
      value: allowToolGrants || approval === "auto" ? approval : "prompt",
      options: allowToolGrants ? ["auto", "prompt", "writes", "approve"] : ["auto", "prompt"],
      change: (value: string) =>
        update({ defaultToolsApprovalMode: value as FormState["defaultToolsApprovalMode"] }),
    },
    {
      key: "required",
      value: form.required ? "requiredOption" : "optional",
      options: ["optional", "requiredOption"],
      change: (value: string) =>
        update({ required: value === "requiredOption" ? true : undefined }),
    },
    {
      key: "readiness",
      value: form.startupReadiness ?? "connection",
      options: ["connection", "catalog"],
      change: (value: string) =>
        update({ startupReadiness: value === "catalog" ? "catalog" : undefined }),
    },
    {
      key: "parallel",
      value:
        form.supportsParallelToolCalls === undefined
          ? "auto"
          : form.supportsParallelToolCalls
            ? "parallelOption"
            : "serial",
      options: ["auto", "serial", "parallelOption"],
      change: (value: string) =>
        update({
          supportsParallelToolCalls: value === "auto" ? undefined : value === "parallelOption",
        }),
    },
  ];
  return (
    <>
      {(
        [
          ["timeoutMs", "60000"],
          ["startupTimeoutMs", "10000"],
          [
            "versionProbeTimeoutMs",
            intl.formatMessage({ id: "settings.mcp.form.versionProbeTimeoutMs.default" }),
          ],
        ] as const
      ).map(([key, placeholder]) => (
        <label
          key={key}
          className="block w-full space-y-1.5 text-ui-base font-medium text-foreground-subtle md:w-48"
        >
          <span>{intl.formatMessage({ id: `settings.mcp.form.${key}` })}</span>
          <NumberInput
            size="lg"
            min={1}
            step={1}
            disabled={
              key === "versionProbeTimeoutMs" &&
              (form.type === "sse" || form.protocolVersion === "legacy")
            }
            aria-invalid={
              key === "versionProbeTimeoutMs" && !hasValidMcpVersionProbeTimeout(form)
                ? true
                : undefined
            }
            placeholder={placeholder}
            value={form[key]}
            onChange={(event) => update({ [key]: event.target.value })}
          />
        </label>
      ))}
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.form.versionProbeTimeoutMs.hint" })}
      </p>
      {!hasValidMcpVersionProbeTimeout(form) && (
        <p role="alert" className="text-ui-sm text-destructive">
          {intl.formatMessage({ id: "settings.mcp.form.versionProbeTimeoutMs.invalid" })}
        </p>
      )}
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
      <div className="grid w-full gap-2 sm:grid-cols-2">
        {choices.map(({ key, value, options, change }) => {
          const label = intl.formatMessage({ id: `settings.mcp.policy.${key}` });
          return (
            <div
              key={key}
              className="min-w-0 space-y-1.5 text-ui-base font-medium text-foreground-subtle"
            >
              <span>{label}</span>
              <Select value={value} onValueChange={change}>
                <SelectTrigger aria-label={label} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option} value={option}>
                      {intl.formatMessage({ id: `settings.mcp.policy.${option}` })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          );
        })}
      </div>
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.policy.defaultApprovalHint" })}
      </p>
      {form.type !== "stdio" && allowToolGrants && (
        <div className="w-full space-y-2">
          {(["bearerTokenEnvVar", "envHttpHeadersJson"] as const).map((key) => (
            <label
              key={key}
              className="block space-y-1.5 text-ui-base font-medium text-foreground-subtle"
            >
              <span>{intl.formatMessage({ id: `settings.mcp.policy.${key}` })}</span>
              <Input
                value={form[key]}
                placeholder={
                  key === "bearerTokenEnvVar" ? "MCP_TOKEN" : '{"X-Tenant":"MCP_TENANT"}'
                }
                onChange={(event) => update({ [key]: event.target.value })}
              />
            </label>
          ))}
          {!hasValidMcpCredentialReferences(form) && (
            <p role="alert" className="text-ui-sm text-destructive">
              {intl.formatMessage({ id: "settings.mcp.policy.invalidCredentials" })}
            </p>
          )}
        </div>
      )}
      <McpToolApprovalsEditor
        names={toolNames}
        value={form.toolApprovals}
        allowToolGrants={allowToolGrants}
        onChange={(toolApprovals) => update({ toolApprovals })}
      />
    </>
  );
}
