import { Lock, ShieldBan, Unlock } from "lucide-react";
import type { ProjectMemoryFileSummary } from "@lcode/services";
import {
  TID_SETTINGS_MEMORY_FILE,
  TID_SETTINGS_MEMORY_FILE_EDITOR_ACTIONS,
  TID_SETTINGS_MEMORY_FILE_ICON,
  TID_SETTINGS_MEMORY_FILE_NAME,
  TID_SETTINGS_MEMORY_FILE_UPDATED_AT,
  testId,
} from "@lcode/shared";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "@/features/file-explorer/model/FileDisplay.js";
import { WorkspaceEditorButtonGroup } from "@/features/file-explorer/WorkspaceEditorButtonGroup.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { formatMemoryUpdatedAt } from "./memoryUpdatedAt.js";

export function MemoryFileListRow({
  file,
  isSelected,
  isLocked,
  recall7d,
  recall30d,
  now,
  onSelect,
  onToggleLock,
  onRejectFile,
}: {
  file: ProjectMemoryFileSummary;
  isSelected: boolean;
  isLocked: boolean;
  recall7d: number;
  recall30d: number;
  now: number;
  onSelect: () => void;
  onToggleLock?: (fileName: string, locked: boolean) => Promise<void>;
  onRejectFile?: (fileName: string) => Promise<void>;
}) {
  const { intl, locale } = useLCodeIntl();

  return (
    <div
      className={cn(
        "flex min-w-0 items-center transition-colors",
        isSelected ? "bg-selected" : "hover:bg-hover/50",
      )}
    >
      <button
        type="button"
        data-testid={testId(TID_SETTINGS_MEMORY_FILE, file.name)}
        aria-current={isSelected ? "true" : undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
      >
        <span
          data-testid={testId(TID_SETTINGS_MEMORY_FILE_ICON, file.name)}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface"
        >
          <FileDisplayIcon
            src={resolveFileDisplayDescriptor(file.path).fileIconSrc}
            size={16}
            className="size-4 shrink-0"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span
              data-testid={testId(TID_SETTINGS_MEMORY_FILE_NAME, file.name)}
              className="truncate text-ui-base font-medium text-foreground"
            >
              {file.name}
            </span>
            {isLocked ? (
              <SettingsStatusBadge tone="brand" shape="pill">
                {intl.formatMessage({ id: "settings.memory.governance.lockedBadge" })}
              </SettingsStatusBadge>
            ) : null}
            {recall30d > 0 ? (
              <SettingsStatusBadge tone="neutral" shape="pill" className="font-mono tabular-nums">
                {intl.formatMessage(
                  { id: "settings.memory.governance.fileRecallBadge" },
                  { d7: recall7d, d30: recall30d },
                )}
              </SettingsStatusBadge>
            ) : null}
          </span>
          <span
            data-testid={testId(TID_SETTINGS_MEMORY_FILE_UPDATED_AT, file.name)}
            className="mt-0.5 block truncate text-ui-xs text-foreground-subtle"
          >
            {formatMemoryUpdatedAt({
              formatMessage: intl.formatMessage,
              locale,
              now,
              updatedAt: file.updatedAt,
            })}
          </span>
        </span>
      </button>
      <span
        data-testid={testId(TID_SETTINGS_MEMORY_FILE_EDITOR_ACTIONS, file.name)}
        className="mr-2.5 flex shrink-0 items-center gap-1"
      >
        {file.kind !== "index" && onToggleLock ? (
          <button
            type="button"
            data-testid={`memory-lock-${file.name}`}
            aria-label={intl.formatMessage({
              id: isLocked
                ? "settings.memory.governance.unlock"
                : "settings.memory.governance.lock",
            })}
            title={intl.formatMessage({
              id: isLocked
                ? "settings.memory.governance.unlock"
                : "settings.memory.governance.lock",
            })}
            onClick={() => void onToggleLock(file.name, !isLocked)}
            className="inline-flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
          >
            {isLocked ? (
              <Lock className="size-3.5 text-primary" aria-hidden="true" />
            ) : (
              <Unlock className="size-3.5" aria-hidden="true" />
            )}
          </button>
        ) : null}
        {file.kind !== "index" && onRejectFile ? (
          <button
            type="button"
            data-testid={`memory-reject-${file.name}`}
            aria-label={intl.formatMessage({ id: "settings.memory.governance.rejectFile" })}
            title={intl.formatMessage({ id: "settings.memory.governance.rejectFile" })}
            onClick={() => void onRejectFile(file.name)}
            className="inline-flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
          >
            <ShieldBan className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <WorkspaceEditorButtonGroup workspaceAbsPath={file.path} />
      </span>
    </div>
  );
}
