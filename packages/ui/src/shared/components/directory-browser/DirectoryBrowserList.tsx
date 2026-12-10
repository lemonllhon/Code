import type { RefObject } from "react";
import type { FileEntry } from "@lcode/shared";
import { ChevronRight, FolderIcon, FolderSymlinkIcon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getDirectoryBrowserEntryIconKind } from "./directoryBrowserHelpers.js";

export function DirectoryBrowserList({
  listRef,
  loading,
  error,
  entries,
  hasFilter,
  disabled,
  onNavigate,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  loading: boolean;
  error: string;
  entries: FileEntry[];
  hasFilter: boolean;
  disabled: boolean;
  onNavigate: (path: string) => void;
}) {
  const { intl } = useLCodeIntl();

  return (
    <div
      ref={listRef}
      data-testid="directory-browser-list"
      aria-busy={loading}
      className="min-h-16 flex-1 flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface"
    >
      {loading ? (
        <div className="p-4 text-center text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "common.loading" })}
        </div>
      ) : error ? null : entries.length === 0 ? (
        <div className="p-4 text-center text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: hasFilter ? "directoryBrowser.noMatches" : "directoryBrowser.noSubdirs",
          })}
        </div>
      ) : (
        entries.map((entry) => {
          const EntryIcon =
            getDirectoryBrowserEntryIconKind(entry) === "folder-symlink"
              ? FolderSymlinkIcon
              : FolderIcon;

          return (
            <button
              type="button"
              key={entry.path}
              disabled={disabled}
              onClick={() => onNavigate(entry.path)}
              className="group flex min-h-9 w-full shrink-0 items-center gap-2 px-3 py-2 text-left text-ui-base transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
            >
              <EntryIcon className="size-4 shrink-0 text-foreground-subtle" />
              <span className="min-w-0 flex-1 truncate" title={entry.name}>
                {entry.name}
              </span>
              <ChevronRight aria-hidden="true" className="size-3.5 text-foreground-subtlest" />
            </button>
          );
        })
      )}
    </div>
  );
}
