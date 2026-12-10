import { useState } from "react";
import type { LCodePluginInfo, LCodePluginScope } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PluginConfigControls } from "./PluginConfigControls.js";
import { buildPluginConfigPatch, type PluginOptionDraftValue } from "./pluginConfigPatch.js";
import type { PluginMcpServerItem } from "./pluginManagedResourceGroups.js";
import { McpFailurePresentation } from "./McpFailurePresentation.js";

export function PluginMcpEditor({
  item,
  plugin,
  scope,
  operationId,
  onSave,
  onBack,
}: {
  item: PluginMcpServerItem;
  plugin: LCodePluginInfo;
  scope: LCodePluginScope;
  operationId: string | null;
  onSave: (patch: ReturnType<typeof buildPluginConfigPatch>) => Promise<boolean>;
  onBack: () => void;
}) {
  const { intl } = useLCodeIntl();
  const [drafts, setDrafts] = useState<Record<string, PluginOptionDraftValue>>({});
  const [saveFailed, setSaveFailed] = useState(false);
  const hasOptions = !item.hostProvided && Object.keys(plugin.userConfig ?? {}).length > 0;
  async function save() {
    const patch = buildPluginConfigPatch(plugin, drafts);
    if (!Object.keys(patch.options).length && !patch.clearOptionKeys.length) return;
    const saved = await onSave(patch);
    setSaveFailed(!saved);
    if (saved) setDrafts({});
  }

  return (
    <div className="min-w-0 space-y-3">
      <Button type="button" variant="ghost" size="sm" onClick={onBack}>
        {intl.formatMessage({ id: "settings.mcp.form.backToList" })}
      </Button>
      <h3 className="break-words text-ui-xl font-semibold">{item.name}</h3>
      <p className="break-words text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.mcp.plugin.managedBy" }, { name: item.pluginName })}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-ui-sm text-foreground-subtle">
        <code className="break-all">{item.runtimeServerName}</code>
        {typeof item.toolCount === "number"
          ? intl.formatMessage(
              { id: "settings.mcp.status.toolCount" },
              { count: String(item.toolCount) },
            )
          : null}
      </div>
      {item.status === "error" ? (
        <McpFailurePresentation error={item.error} failureKind={item.failureKind} />
      ) : null}
      {hasOptions ? (
        <PluginConfigControls
          plugin={plugin}
          scope={scope}
          operationId={operationId}
          getValue={(current, key, option) => {
            const draft = drafts[key];
            if (draft === null) return "";
            return (
              draft ??
              current.configuredOptions?.[key] ??
              option.default ??
              (option.type === "boolean" ? false : "")
            );
          }}
          isOptionClearPending={(_, key) => drafts[key] === null}
          onClearOption={(_, key, clear) =>
            setDrafts(({ [key]: _removed, ...rest }) => (clear ? { ...rest, [key]: null } : rest))
          }
          onSetDraft={(_, key, value) => setDrafts((previous) => ({ ...previous, [key]: value }))}
          onSave={() => void save()}
        />
      ) : (
        <p className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: item.hostProvided
              ? "settings.mcp.plugin.hostManaged"
              : "settings.mcp.plugin.noOptions",
          })}
        </p>
      )}
      {saveFailed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {intl.formatMessage({ id: "settings.mcp.plugin.saveFailed" })}
        </p>
      ) : null}
    </div>
  );
}
