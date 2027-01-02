import { useState } from "react";
import { Link2Off, Trash2Icon } from "lucide-react";
import type { WorktreeBinding, WorktreeIntegration } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function WorktreeDiscardControl({
  binding,
  operation,
  disabled,
  pending,
  error,
  onDiscard,
  defaultOpen = false,
}: {
  binding: WorktreeBinding;
  operation: WorktreeIntegration | null;
  disabled: boolean;
  pending: boolean;
  error?: string;
  onDiscard: () => Promise<boolean>;
  defaultOpen?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(defaultOpen);
  const detach = binding.external === true;
  const action = intl.formatMessage({ id: detach ? "worktree.detach" : "worktree.discard" });
  // 切换分支后仍只确认删除登记的任务分支。重试时健康投影可能已消失，沿用 Host 冻结的保留范围。
  const switched = binding.health?.kind === "branch-changed" || binding.deletion?.preservedCheckout;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <Button
        type="button"
        variant={detach ? "outline" : "destructive"}
        data-testid="worktree-discard"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {detach ? <Link2Off className="size-4" /> : <Trash2Icon className="size-4" />}
        {action}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
      >
        <AlertDialogContent
          data-testid="worktree-discard-dialog"
          className="max-h-[85dvh] overflow-y-auto"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {intl.formatMessage({
                id: detach ? "worktree.detachTitle" : "worktree.discardTitle",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {intl.formatMessage({
                id: detach
                  ? "worktree.detachDescription"
                  : switched
                    ? "worktree.discardSwitchedDescription"
                    : "worktree.discardDescription",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {!detach && binding.environmentRef ? (
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "runtimeEnvironment.lifecycleData" })}
            </p>
          ) : null}
          <dl className="space-y-2 text-ui-sm">
            <div>
              <dt className="text-foreground-subtle">
                {intl.formatMessage({
                  id: detach ? "settings.worktrees.directory" : "worktree.discardDirectory",
                })}
              </dt>
              <dd className="break-all font-mono">{binding.checkoutPath}</dd>
            </div>
            <div>
              <dt className="text-foreground-subtle">
                {intl.formatMessage({
                  id: detach ? "settings.worktrees.branch" : "worktree.discardBranch",
                })}
              </dt>
              <dd className="break-all font-mono">{binding.branch}</dd>
            </div>
            {!detach && operation ? (
              <div>
                <dt className="text-foreground-subtle">
                  {intl.formatMessage({ id: "worktree.integrationDirectory" })}
                </dt>
                <dd className="break-all font-mono">{operation.checkoutPath}</dd>
              </div>
            ) : null}
          </dl>
          {error ? (
            <p role="alert" className="break-words text-ui-sm text-destructive">
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button type="button" variant="outline" disabled={pending}>
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
            </AlertDialogCancel>
            <Button
              type="button"
              variant={detach ? "default" : "destructive"}
              data-testid="worktree-discard-confirm"
              disabled={disabled}
              onClick={() => {
                void onDiscard().then((success) => {
                  if (success) setOpen(false);
                });
              }}
            >
              {intl.formatMessage({
                id: detach
                  ? pending
                    ? "worktree.detachPending"
                    : "worktree.detach"
                  : pending
                    ? "worktree.discardPending"
                    : "worktree.discardConfirm",
              })}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
