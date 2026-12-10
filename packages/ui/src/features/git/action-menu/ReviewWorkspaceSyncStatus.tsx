import type { ReviewWorkspaceProjection } from "@/features/git/store/reviewWorkspaceState.js";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function ReviewWorkspaceSyncStatus({
  status,
  onRetry,
  onResolve,
}: {
  status: ReviewWorkspaceProjection["status"];
  onRetry: () => void;
  onResolve: (useLocal: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  if (status === "ready") return null;
  const text = (key: string) => intl.formatMessage({ id: `git.review.sync.${key}` });
  return (
    <div
      // 逐字保存是正常状态；原先反复插入状态条会改变分区高度并使编辑框抖动。
      className={
        status === "saving" ? "sr-only" : "space-y-2 px-4 py-2 text-ui-sm text-foreground-subtle"
      }
      role={status === "conflict" || status === "error" ? "alert" : "status"}
      data-testid="review-sync-status"
    >
      <p>{text(status)}</p>
      {status === "error" ? (
        <Button size="sm" variant="outline" type="button" onClick={onRetry}>
          {text("retry")}
        </Button>
      ) : null}
      {status === "conflict" ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" type="button" onClick={() => onResolve(false)}>
            {text("useHost")}
          </Button>
          <Button size="sm" variant="outline" type="button" onClick={() => onResolve(true)}>
            {text("useLocal")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
