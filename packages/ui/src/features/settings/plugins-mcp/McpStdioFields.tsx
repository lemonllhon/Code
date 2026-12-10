import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { hasValidMcpStdioFields, type FormState } from "./mcpSettingsShared.js";

function nextRowId(rows: readonly { id: number }[]): number {
  return rows.reduce((next, row) => Math.max(next, row.id + 1), 0);
}

export function McpStdioFields({
  form,
  update,
}: {
  form: FormState;
  update: (patch: Partial<FormState>) => void;
}) {
  const { intl } = useLCodeIntl();
  const label = (key: string) => intl.formatMessage({ id: `settings.mcp.form.${key}` });
  const invalid = !hasValidMcpStdioFields(form);
  return (
    <>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1.5 text-ui-base font-medium">{label("args")}</legend>
        {form.args.map((row, index) => (
          <div key={row.id} className="flex items-center gap-2">
            <Input
              aria-label={intl.formatMessage(
                { id: "settings.mcp.form.argRow" },
                { index: index + 1 },
              )}
              value={row.value}
              className="min-w-0 flex-1"
              onChange={(event) =>
                update({
                  args: form.args.map((item) =>
                    item.id === row.id ? { ...item, value: event.target.value } : item,
                  ),
                })
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage(
                { id: "settings.mcp.form.removeArg" },
                { index: index + 1 },
              )}
              onClick={() => update({ args: form.args.filter((item) => item.id !== row.id) })}
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => update({ args: [...form.args, { id: nextRowId(form.args), value: "" }] })}
        >
          <Plus className="size-4" aria-hidden="true" />
          {label("addArg")}
        </Button>
      </fieldset>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1.5 text-ui-base font-medium">{label("envOptional")}</legend>
        {form.env.map((row, index) => (
          <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              {(["name", "value"] as const).map((field) => (
                <Input
                  key={field}
                  aria-label={intl.formatMessage(
                    {
                      id:
                        field === "name"
                          ? "settings.mcp.form.envName"
                          : "settings.mcp.form.envValue",
                    },
                    { index: index + 1 },
                  )}
                  placeholder={field === "name" ? "MY_API_KEY" : undefined}
                  value={row[field]}
                  type={field === "value" ? "password" : "text"}
                  autoComplete="off"
                  onChange={(event) =>
                    update({
                      env: form.env.map((item) =>
                        item.id === row.id ? { ...item, [field]: event.target.value } : item,
                      ),
                    })
                  }
                />
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage(
                { id: "settings.mcp.form.removeEnv" },
                { index: index + 1 },
              )}
              onClick={() => update({ env: form.env.filter((item) => item.id !== row.id) })}
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            update({ env: [...form.env, { id: nextRowId(form.env), name: "", value: "" }] })
          }
        >
          <Plus className="size-4" aria-hidden="true" />
          {label("addEnv")}
        </Button>
        {invalid ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {label("invalidStdio")}
          </p>
        ) : null}
      </fieldset>
    </>
  );
}
