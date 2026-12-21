import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  TID_SETTINGS_MEMORY_STORAGE_LOCATION,
  TID_SETTINGS_MEMORY_STORAGE_FEEDBACK,
} from "@lcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type {
  MemoryStorageChangeResult,
  MemoryStorageLocation,
} from "@/features/settings/prompts-memory/hooks/useMemoryStorageSettings.js";
import { runUserActionAsync } from "@/shared/lib/userActionTelemetry.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";

export function MemoryStorageLocationControl({
  location,
  disabled,
  onChange,
}: {
  location: MemoryStorageLocation;
  disabled: boolean;
  onChange: (location: MemoryStorageLocation) => Promise<MemoryStorageChangeResult>;
}) {
  const { intl } = useLCodeIntl();
  const feedbackId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MemoryStorageChangeResult | null>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  // 其他窗口切换首选位置后，不能在切回时重新展示上一次迁移的回退和冲突统计。
  useEffect(() => {
    setResult((previous) => (previous?.location === location ? previous : null));
  }, [location]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function change(value: string) {
    if (
      disabled ||
      inFlight.current ||
      value === location ||
      (value !== "profile" && value !== "workspace")
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const committed = await runUserActionAsync({
        input: {
          featureId: "settings.memory",
          action: "change_storage_location",
          trigger: "select",
        },
        operation: () => onChange(value),
        completed: { resultSource: "platform_result" },
        failureStage: "storage_location_change",
      });
      if (active.current) setResult(committed);
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
  }
  const message = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.memory.storage.${key}` }, values);
  const quantity = (key: "project" | "file" | "conflict", count: number) =>
    message(`${key}.${count === 1 ? "one" : "other"}`, { count });
  const saved = result?.location === location ? result : null;
  return (
    <>
      <SettingsRow
        label={message("label")}
        description={message("description")}
        controlLayout="wide"
        control={
          <Select
            value={location}
            disabled={disabled || busy}
            onValueChange={(value) => void change(value)}
          >
            <SelectTrigger
              size="lg"
              className="w-full"
              aria-label={message("label")}
              aria-describedby={feedbackId}
              title={message(location)}
              data-testid={TID_SETTINGS_MEMORY_STORAGE_LOCATION}
            >
              <SelectValue>{message(location)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="profile">{message("profile")}</SelectItem>
              <SelectItem value="workspace">{message("workspace")}</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <div
        id={feedbackId}
        className="min-w-0 space-y-1 px-4 pb-3 text-ui-sm leading-5 text-foreground-subtle"
        data-testid={TID_SETTINGS_MEMORY_STORAGE_FEEDBACK}
      >
        {busy ? (
          <span role="status" className="inline-flex items-center gap-1.5">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            {message("saving")}
          </span>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive">
            {intl.formatMessage({ id: "settings.memory.storage.failed" }, { reason: error })}
          </p>
        ) : null}
        {saved ? (
          <div role="status">
            <p>
              {message("saved", {
                files: quantity("file", saved.copiedCount),
                conflicts: quantity("conflict", saved.conflictCount),
              })}
            </p>
            {saved.fallbackCount ? (
              <p>{message("fallback", { projects: quantity("project", saved.fallbackCount) })}</p>
            ) : null}
            {saved.unavailableCount ? (
              <p>
                {message("unavailable", { projects: quantity("project", saved.unavailableCount) })}
              </p>
            ) : null}
          </div>
        ) : null}
        <p>{message(location === "workspace" ? "workspacePolicy" : "profilePolicy")}</p>
        <p>{message("timing")}</p>
      </div>
    </>
  );
}
