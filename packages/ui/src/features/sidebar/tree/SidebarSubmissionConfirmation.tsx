import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarSubmissionConfirmation() {
  const organization = useSidebarOrganization();
  const text = useSidebarText();
  const recovery = organization?.unconfirmed;
  if (!organization || !recovery || recovery.dialog !== organization.dialog) return null;
  const close = () => organization.showDialog(null, recovery.dialog);
  const confirm = async () => {
    const outcome = await organization.submit(recovery.request, { dialog: recovery.dialog });
    if (outcome === "applied" || outcome === "conflict" || outcome === "failed") close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !organization.pending) close();
      }}
    >
      <DialogContent
        className="max-w-md"
        data-testid="sidebar-organization-dialog"
        showCloseButton={!organization.pending}
      >
        <DialogHeader>
          <DialogTitle>
            {text(recovery.dialog.type === "undo" ? "undo" : "confirmPreviousSubmission")}
          </DialogTitle>
          <DialogDescription>{text("submissionUnconfirmed")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={organization.pending} onClick={close}>
            {text("closeSubmission")}
          </Button>
          <Button disabled={!organization.writable} onClick={() => void confirm()}>
            {text("confirmPreviousSubmission")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
