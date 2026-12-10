import type { RefObject } from "react";
import { ArrowUp, Eye, EyeOff, FolderPlus, HardDrive, House } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function DirectoryBrowserToolbar({
  parentPath,
  homePath,
  canCreateDirectory,
  canOpenCreateFolder,
  creatingFolder,
  creatingSubmitting,
  showHiddenDirectories,
  newFolderTriggerRef,
  onGoUp,
  onGoHome,
  onGoRoot,
  onToggleCreateFolder,
  onToggleHiddenDirectories,
}: {
  parentPath: string | null;
  homePath: string;
  canCreateDirectory: boolean;
  canOpenCreateFolder: boolean;
  creatingFolder: boolean;
  creatingSubmitting: boolean;
  showHiddenDirectories: boolean;
  newFolderTriggerRef: RefObject<HTMLButtonElement | null>;
  onGoUp: () => void;
  onGoHome: () => void;
  onGoRoot: () => void;
  onToggleCreateFolder: () => void;
  onToggleHiddenDirectories: () => void;
}) {
  const { intl } = useLCodeIntl();

  return (
    <div className="flex flex-wrap items-center justify-between gap-1">
      <div className="flex flex-wrap items-center gap-1">
        <TooltipButton
          type="button"
          variant="ghost"
          size="sm"
          disabled={!parentPath || creatingSubmitting}
          hint={intl.formatMessage({ id: "directoryBrowser.parent" })}
          aria-label={intl.formatMessage({ id: "directoryBrowser.parent" })}
          onClick={onGoUp}
        >
          <ArrowUp className="size-4" />
        </TooltipButton>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!homePath || creatingSubmitting}
          onClick={onGoHome}
        >
          <House className="size-4 text-foreground-subtle" />
          {intl.formatMessage({ id: "directoryBrowser.home" })}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!homePath || creatingSubmitting}
          onClick={onGoRoot}
        >
          <HardDrive className="size-4 text-foreground-subtle" />
          {intl.formatMessage({ id: "directoryBrowser.root" })}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {canCreateDirectory ? (
          <Button
            ref={newFolderTriggerRef}
            type="button"
            variant={creatingFolder ? "secondary" : "ghost"}
            size="sm"
            aria-expanded={creatingFolder}
            disabled={creatingSubmitting || (!creatingFolder && !canOpenCreateFolder)}
            data-testid="directory-browser-new-folder-trigger"
            onClick={onToggleCreateFolder}
          >
            <FolderPlus className="size-4 text-foreground-subtle" />
            {intl.formatMessage({ id: "directoryBrowser.newFolder" })}
          </Button>
        ) : null}
        <Button
          type="button"
          variant={showHiddenDirectories ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={showHiddenDirectories}
          disabled={creatingSubmitting}
          onClick={onToggleHiddenDirectories}
        >
          {showHiddenDirectories ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          {intl.formatMessage({
            id: showHiddenDirectories
              ? "directoryBrowser.hideHidden"
              : "directoryBrowser.showHidden",
          })}
        </Button>
      </div>
    </div>
  );
}
