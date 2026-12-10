import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { WorktreeCreationPanel } from "@/features/worktree/WorktreeCreationPanel.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog.js";

export function WorktreeSettingsCreation({
  project,
  open,
  onOpenChange,
  refresh,
}: {
  project: WorkspaceTabState;
  open: boolean;
  onOpenChange(open: boolean): void;
  refresh(): Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) void refresh();
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{intl.formatMessage({ id: "worktree.flex.create" })}</DialogTitle>
          <DialogDescription className="break-all">{project.workspacePath}</DialogDescription>
        </DialogHeader>
        {open ? (
          <WorktreeCreationPanel
            key={project.workspaceIdentity?.trim() || project.workspacePath}
            workspacePath={project.workspacePath}
            workspaceIdentity={project.workspaceIdentity}
            onDone={() => {
              onOpenChange(false);
              void refresh();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
