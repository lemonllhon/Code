import { Check, CheckCheck, ShieldAlert, X } from "lucide-react";
import type { TeamApproval, TeamMember } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function TeamApprovalCards({
  approvals,
  memberById,
  busy,
  onResolve,
}: {
  approvals: readonly TeamApproval[];
  memberById: ReadonlyMap<string, TeamMember>;
  busy: boolean;
  onResolve: (approvalId: string, decision: "approve" | "approve_always" | "reject") => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });

  if (approvals.length === 0) return null;

  return (
    <>
      {approvals.map((approval) => {
        const owner = memberById.get(approval.memberId);
        return (
          <div
            key={approval.approvalId}
            data-testid={`team-approval-card-${approval.approvalId}`}
            className="rounded-xl border border-red-500/40 bg-red-500/5 p-3.5"
          >
            <div className="flex items-center gap-2 text-ui-sm font-semibold text-foreground">
              <ShieldAlert className="size-4 text-red-600 dark:text-red-400" />
              <span>{t("teamChat.room.approvalTitle")}</span>
              {owner ? (
                <span className="text-ui-xs font-normal text-foreground-muted">
                  · {owner.displayName}
                </span>
              ) : null}
            </div>
            <div className="mt-1 text-ui-sm font-medium text-foreground">{approval.title}</div>
            <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 font-mono text-ui-xs text-foreground-muted">
              {approval.detail}
            </pre>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                data-testid={`team-approval-approve-${approval.approvalId}`}
                disabled={busy}
                onClick={() => onResolve(approval.approvalId, "approve")}
                className="gap-1"
              >
                <Check className="size-3.5" />
                {t("teamChat.room.approvalApprove")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid={`team-approval-approve-always-${approval.approvalId}`}
                disabled={busy}
                onClick={() => onResolve(approval.approvalId, "approve_always")}
                className="gap-1"
              >
                <CheckCheck className="size-3.5" />
                {t("teamChat.room.approvalApproveAlways")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid={`team-approval-reject-${approval.approvalId}`}
                disabled={busy}
                onClick={() => onResolve(approval.approvalId, "reject")}
                className="gap-1"
              >
                <X className="size-3.5" />
                {t("teamChat.room.approvalReject")}
              </Button>
            </div>
          </div>
        );
      })}
    </>
  );
}
