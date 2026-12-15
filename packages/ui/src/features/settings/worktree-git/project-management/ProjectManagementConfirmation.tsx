import type { RefObject } from "react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import type { RemoteDeletionStage } from "@/features/sidebar/hooks/useProjectDeletion.js";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import type { ManagedProjectRow } from "./ProjectManagementRow.js";
import { useProjectManagementText } from "./projectManagementText.js";

const confirmationNotes = {
  archive: "archiveNote",
  restore: "restoreNote",
  delete: "deleteNote",
} as const;

export type ProjectManagementChange = keyof typeof confirmationNotes;
export type PendingProjectManagementChange = {
  action: ProjectManagementChange;
  rows: readonly ManagedProjectRow[];
  failures?: ReadonlyMap<string, string>;
};

export function ProjectManagementConfirmation({
  pending,
  busy,
  stage,
  recordsOnly,
  onRecordsOnlyChange,
  anchor,
  fallback,
  onClose,
  onConfirm,
}: {
  pending?: PendingProjectManagementChange;
  busy: boolean;
  stage?: RemoteDeletionStage;
  recordsOnly: boolean;
  onRecordsOnlyChange: (checked: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
  fallback: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const text = useProjectManagementText();
  const deleting = pending?.action === "delete";
  const includesRemote =
    deleting && pending.rows.some((row) => Boolean(row.target.workspaceIdentity));
  const includesLocalMixed =
    deleting &&
    pending.rows.some(
      (row) => row.kind === "mixed" && !row.target.workspaceIdentity && !row.combination,
    );
  return (
    <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && !busy && onClose()}>
      {pending && (
        <AlertDialogContent
          data-testid="project-management-confirm"
          aria-busy={busy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (anchor.current?.isConnected ? anchor.current : fallback.current)?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {text(recordsOnly ? "removeRecords" : pending.action)} · {pending.rows.length}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {text(recordsOnly ? "recordsNote" : confirmationNotes[pending.action])}
              {includesRemote && !recordsOnly && (
                <span className="mt-1 block">{text("deleteOfflineNote")}</span>
              )}
              {includesLocalMixed && (
                <span className="mt-1 block">{text("deleteLocalMixedNote")}</span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pending.failures && (
            <p role="alert" className="text-ui-sm text-destructive">
              {text(deleting ? "deleteFailed" : "failed")}
            </p>
          )}
          <ul className="max-h-40 space-y-2 overflow-auto rounded-lg bg-surface p-2 text-ui-sm">
            {pending.rows.map((row) => (
              <li key={row.key} className="wrap-anywhere">
                <div className="font-medium">{row.name}</div>
                <div className="text-ui-xs text-foreground-subtle">
                  {row.deviceLabel ?? text(row.kind)} · {row.target.workspacePath}
                </div>
                {deleting && pending.failures?.has(row.key) && (
                  <div className="text-ui-xs text-destructive">{pending.failures.get(row.key)}</div>
                )}
              </li>
            ))}
          </ul>
          {deleting && pending.rows.every((row) => row.offline) && (
            <label className="flex items-center gap-2 text-ui-sm">
              <Checkbox
                checked={recordsOnly}
                disabled={busy || !!pending.failures}
                onCheckedChange={(checked) => onRecordsOnlyChange(checked === true)}
              />
              {text("recordsOnly")}
            </label>
          )}
          {busy && stage && (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              <span>{text(stage.name)}</span>
            </p>
          )}
          <AlertDialogFooter>
            {stage?.name === "connectingRemote" ? (
              <Button variant="outline" onClick={stage.cancel}>
                {text("cancelDeletion")}
              </Button>
            ) : (
              <AlertDialogCancel disabled={busy}>
                {text(pending.failures ? "close" : "cancel")}
              </AlertDialogCancel>
            )}
            <Button
              disabled={busy}
              variant={deleting ? "destructive" : "default"}
              data-testid="project-management-confirm-submit"
              onClick={onConfirm}
            >
              {text(
                busy
                  ? "processing"
                  : pending.failures
                    ? "retry"
                    : recordsOnly
                      ? "removeRecords"
                      : pending.action,
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
