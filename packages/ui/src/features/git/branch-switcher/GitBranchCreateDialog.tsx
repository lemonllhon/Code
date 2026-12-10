import { type FormEvent } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LoaderIcon } from "lucide-react";
import { Label } from "@/components/ui/label.js";

interface GitBranchCreateDialogProps {
  open: boolean;
  forWorktreeDraft?: boolean;
  branchName: string;
  mutationPending: boolean;
  onOpenChange: (nextOpen: boolean) => void;
  onBranchNameChange: (nextValue: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

export function GitBranchCreateDialog({
  open,
  forWorktreeDraft,
  branchName,
  mutationPending,
  onOpenChange,
  onBranchNameChange,
  onCancel,
  onSubmit,
}: GitBranchCreateDialogProps) {
  const { intl } = useLCodeIntl();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-0 rounded-2xl p-0 overflow-hidden">
        <DialogHeader className="gap-2 px-6 py-5 pb-0">
          <DialogTitle className="text-ui-xl font-medium text-foreground">
            {intl.formatMessage({
              id: forWorktreeDraft
                ? "worktree.flex.draftCreateBranch"
                : "git.branchSwitcher.createDialog.title",
            })}
          </DialogTitle>
          <DialogDescription className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({
              id: forWorktreeDraft
                ? "worktree.flex.draftCreateBranchDescription"
                : "git.branchSwitcher.createDialog.description",
            })}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-5 px-6 py-6"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <div className="space-y-2">
            <Label
              htmlFor="git-branch-switcher-create-input"
              className="inline-flex text-ui-base font-medium text-foreground-subtle"
            >
              {intl.formatMessage({
                id: "git.branchSwitcher.createDialog.nameLabel",
              })}
            </Label>
            <Input
              id="git-branch-switcher-create-input"
              size="lg"
              autoFocus
              value={branchName}
              disabled={mutationPending}
              placeholder={intl.formatMessage({
                id: "git.branchSwitcher.createDialog.placeholder",
              })}
              className="h-10 rounded-lg bg-background/50"
              onChange={(event) => {
                onBranchNameChange(event.target.value);
              }}
            />
            {!forWorktreeDraft && (
              <p className="text-ui-base text-foreground-subtle">
                {intl.formatMessage({
                  id: "git.branchSwitcher.createDialog.helper",
                })}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 pt-4">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              onClick={onCancel}
              disabled={mutationPending}
              className="h-10 min-w-0 px-5"
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={mutationPending || branchName.trim().length === 0}
              className="h-10 min-w-0 px-5"
            >
              {mutationPending ? <LoaderIcon className="size-4 animate-spin" /> : null}
              {intl.formatMessage({
                id: forWorktreeDraft
                  ? "worktree.flex.draftUseBranchName"
                  : "git.branchSwitcher.createDialog.confirm",
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
