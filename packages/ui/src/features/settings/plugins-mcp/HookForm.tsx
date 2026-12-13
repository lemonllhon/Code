/* eslint-disable max-lines -- Hook 表单集中维护 runner 类型、Scope 与高级兼容字段。 */
import { useCallback, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import type { Hook, HookConfig, HookEvent, HookType } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsFormTextarea } from "@/features/settings/shell/SettingsFormTextarea.js";
import { SettingsFormActions } from "@/features/settings/shell/SettingsFormActions.js";
import { getPluginWorkspaceKey } from "./PluginScopeMenu.js";
import {
  formatHookCustomJson,
  HOOK_EVENTS,
  HookFormField as Field,
  HookScopeMenu,
} from "./HookFormPrimitives.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";

interface HookFormProps {
  hook?: Hook;
  workspaceAvailable?: boolean;
  defaultStorageLevel?: "user" | "project";
  onSave: (config: HookConfig) => void;
  onCancel: () => void;
  onDelete?: (hook: Hook) => void;
  isEditing?: boolean;
  saving?: boolean;
  saveDisabled?: boolean;
  workspaceTabs?: WorkspaceTabState[];
  selectedScopeKey?: string;
  onScopeKeyChange?: (scopeKey: string) => void;
}

export function HookForm({
  hook,
  workspaceAvailable = false,
  defaultStorageLevel = "user",
  onSave,
  onCancel,
  onDelete,
  isEditing = false,
  saving = false,
  saveDisabled = false,
  workspaceTabs = [],
  selectedScopeKey,
  onScopeKeyChange,
}: HookFormProps) {
  const { intl } = useLCodeIntl();
  const initialStorageLevel = hook?.location?.scope === "project" ? "project" : "user";
  const hasSelectableWorkspaces = workspaceAvailable || workspaceTabs.length > 0;
  const [storageLevel, setStorageLevel] = useState<"user" | "project">(
    hasSelectableWorkspaces ? (hook ? initialStorageLevel : defaultStorageLevel) : "user",
  );
  const initialWorkspaceKey = workspaceTabs[0] ? getPluginWorkspaceKey(workspaceTabs[0]) : "user";
  const scopeKey = selectedScopeKey ?? (storageLevel === "project" ? initialWorkspaceKey : "user");
  const [event, setEvent] = useState<HookEvent>(hook?.event ?? "PreToolUse");
  const [type, setType] = useState<HookType>(hook?.type ?? "process");
  const [matcher, setMatcher] = useState(hook?.matcher ?? "");
  const [command, setCommand] = useState(hook?.command ?? "");
  const [args, setArgs] = useState((hook?.args ?? []).join("\n"));
  const [asyncCommand, setAsyncCommand] = useState(hook?.async ?? false);
  const [shell, setShell] = useState(typeof hook?.shell === "string" ? hook.shell : "");
  const [preserveBooleanShell, setPreserveBooleanShell] = useState(hook?.shell === true);
  const [statusMessage, setStatusMessage] = useState(hook?.statusMessage ?? "");
  const [timeout, setTimeout] = useState(String(hook?.timeout ?? 60));
  const [customJson, setCustomJson] = useState(formatHookCustomJson(hook?.custom));
  const [customError, setCustomError] = useState<string | null>(null);
  const parsedTimeout = timeout.trim() === "" ? 60 : Number(timeout);
  const timeoutValid = Number.isFinite(parsedTimeout) && parsedTimeout > 0;
  const customJsonValid = (() => {
    if (!customJson.trim()) return true;
    try {
      const parsed = JSON.parse(customJson) as unknown;
      return Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed));
    } catch {
      return false;
    }
  })();
  const canSave = Boolean(
    !saving && !saveDisabled && command.trim() && timeoutValid && customJsonValid,
  );

  const handleSave = useCallback(() => {
    if (!command.trim() || !timeoutValid || saving || saveDisabled) return;

    let custom: Record<string, unknown> | undefined;
    if (customJson.trim()) {
      try {
        const parsed = JSON.parse(customJson) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setCustomError(intl.formatMessage({ id: "settings.hooks.customJsonObjectError" }));
          return;
        }
        custom = parsed as Record<string, unknown>;
      } catch {
        setCustomError(intl.formatMessage({ id: "settings.hooks.customJsonParseError" }));
        return;
      }
    }

    setCustomError(null);
    onSave({
      event,
      matcher: matcher.trim() || undefined,
      type,
      command: command.trim(),
      ...(type === "process"
        ? {
            args: args
              .split("\n")
              .map((arg) => arg.trim())
              .filter(Boolean),
          }
        : {
            async: asyncCommand,
            shell: shell.trim() || (preserveBooleanShell ? true : undefined),
          }),
      statusMessage: statusMessage.trim() || undefined,
      timeout: parsedTimeout,
      enabled: hook?.enabled ?? true,
      custom,
      storageLevel,
    });
  }, [
    args,
    asyncCommand,
    command,
    customJson,
    event,
    hook?.enabled,
    intl,
    matcher,
    onSave,
    parsedTimeout,
    preserveBooleanShell,
    saveDisabled,
    saving,
    shell,
    statusMessage,
    storageLevel,
    timeoutValid,
    type,
  ]);

  return (
    <div className="space-y-4" data-testid="hooks-form">
      <div className="space-y-1">
        <h3 className="text-ui-xl font-semibold text-foreground">
          {intl.formatMessage({
            id: isEditing ? "settings.hooks.edit" : "settings.hooks.add",
          })}
        </h3>
        <p className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.hooks.description" })}
        </p>
      </div>

      <div className="space-y-3 rounded-xl border border-card-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid w-full min-w-0 gap-3 sm:grid-cols-2 md:w-auto">
            <Field label={intl.formatMessage({ id: "settings.hooks.event" })} htmlFor="hook-event">
              <Select value={event} onValueChange={(value) => setEvent(value as HookEvent)}>
                <SelectTrigger id="hook-event" size="lg" className="w-full md:w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {HOOK_EVENTS.map((hookEvent) => (
                    <SelectItem key={hookEvent} value={hookEvent}>
                      {hookEvent}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={intl.formatMessage({ id: "settings.hooks.type" })} htmlFor="hook-runner">
              <Select value={type} onValueChange={(value) => setType(value as HookType)}>
                <SelectTrigger id="hook-runner" size="lg" className="w-full md:w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["process", "command"] as const).map((hookType) => (
                    <SelectItem key={hookType} value={hookType}>
                      {intl.formatMessage({
                        id: `settings.hooks.type.${hookType}`,
                      })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <HookScopeMenu
            disabled={Boolean(hook)}
            scopeKey={scopeKey}
            workspaceTabs={hasSelectableWorkspaces ? workspaceTabs : []}
            onChange={(nextScopeKey) => {
              setStorageLevel(nextScopeKey === "user" ? "user" : "project");
              onScopeKeyChange?.(nextScopeKey);
            }}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={intl.formatMessage({ id: "settings.hooks.matcher" })} htmlFor="matcher">
            <Input
              id="matcher"
              size="lg"
              value={matcher}
              onChange={(event) => setMatcher(event.target.value)}
              placeholder={intl.formatMessage({
                id: "settings.hooks.matcherPlaceholder",
              })}
            />
            <p className="text-ui-sm text-foreground-subtlest">
              {intl.formatMessage({ id: "settings.hooks.matcherHint" })}
            </p>
          </Field>

          <Field label={intl.formatMessage({ id: "settings.hooks.command" })} htmlFor="command">
            <Input
              id="command"
              size="lg"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder={intl.formatMessage({
                id: "settings.hooks.commandPlaceholder",
              })}
              className="font-mono"
            />
          </Field>
        </div>

        {type === "process" ? (
          <Field label={intl.formatMessage({ id: "settings.hooks.args" })} htmlFor="args">
            <SettingsFormTextarea
              id="args"
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder={intl.formatMessage({
                id: "settings.hooks.argsPlaceholder",
              })}
              rows={4}
              className="resize-y font-mono"
            />
            <p className="text-ui-sm text-foreground-subtlest">
              {intl.formatMessage({ id: "settings.hooks.argsHint" })}
            </p>
          </Field>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={intl.formatMessage({ id: "settings.hooks.shell" })} htmlFor="hook-shell">
              <Input
                id="hook-shell"
                size="lg"
                value={shell}
                onChange={(event) => {
                  setShell(event.target.value);
                  setPreserveBooleanShell(false);
                }}
                placeholder={intl.formatMessage({
                  id: "settings.hooks.shellPlaceholder",
                })}
                className="font-mono"
              />
            </Field>
            <div className="flex items-end justify-between gap-4 pb-1">
              <Label htmlFor="hook-async-command">
                {intl.formatMessage({ id: "settings.hooks.async" })}
              </Label>
              <Switch
                id="hook-async-command"
                checked={asyncCommand}
                onCheckedChange={setAsyncCommand}
              />
            </div>
          </div>
        )}

        <Disclosure
          className="border-t border-border pt-3"
          label={intl.formatMessage({ id: "settings.hooks.advanced" })}
          keepMounted
        >
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={intl.formatMessage({ id: "settings.hooks.timeout" })} htmlFor="timeout">
                <NumberInput
                  id="timeout"
                  size="lg"
                  inputMode="decimal"
                  min={0.1}
                  step="any"
                  value={timeout}
                  onChange={(event) => setTimeout(event.target.value)}
                  className="w-28"
                />
                {!timeoutValid ? (
                  <p className="text-ui-base text-destructive">
                    {intl.formatMessage({ id: "settings.hooks.timeoutError" })}
                  </p>
                ) : (
                  <p className="text-ui-base text-foreground-subtlest">
                    {intl.formatMessage({ id: "settings.hooks.timeoutHint" })}
                  </p>
                )}
              </Field>

              <Field
                label={intl.formatMessage({
                  id: "settings.hooks.statusMessage",
                })}
                htmlFor="hook-status-message"
              >
                <Input
                  id="hook-status-message"
                  size="lg"
                  value={statusMessage}
                  onChange={(event) => setStatusMessage(event.target.value)}
                  placeholder={intl.formatMessage({
                    id: "settings.hooks.statusMessagePlaceholder",
                  })}
                />
              </Field>
            </div>

            <Field
              label={intl.formatMessage({ id: "settings.hooks.customJson" })}
              htmlFor="hook-custom-json"
            >
              <SettingsFormTextarea
                id="hook-custom-json"
                value={customJson}
                onChange={(event) => setCustomJson(event.target.value)}
                rows={5}
                className="resize-y font-mono text-ui-base"
                placeholder={'{\n  "customKey": "value"\n}'}
              />
              {customError ? <p className="text-ui-base text-destructive">{customError}</p> : null}
            </Field>
          </div>
        </Disclosure>

        <SettingsFormActions
          leadingAction={
            hook && onDelete ? (
              <Button
                type="button"
                variant="link"
                size="lg"
                className="px-0 text-destructive hover:text-destructive"
                onClick={() => onDelete(hook)}
                disabled={saving}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({ id: "common.delete" })}
              </Button>
            ) : undefined
          }
        >
          <Button size="lg" onClick={handleSave} disabled={!canSave}>
            {saving
              ? intl.formatMessage({ id: "common.saving" })
              : intl.formatMessage({ id: "common.save" })}
          </Button>
          <Button variant="ghost" size="lg" onClick={onCancel} disabled={saving}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        </SettingsFormActions>
      </div>
    </div>
  );
}
