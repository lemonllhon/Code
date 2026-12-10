import type { BackupKind, BackupSelection } from "@lcode/services";
import type { BackupSettingsController } from "@/features/settings/backup/hooks/useBackupSettings.js";
import type { useGitBackupRouting } from "@/features/settings/backup/hooks/useGitBackupRouting.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Label } from "@/components/ui/label.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { GitBackupWorkspaceSelector } from "@/features/settings/backup/git-backup/GitBackupWorkspaceSelector.js";
import { BackupPolicyControls } from "./BackupPolicyControls.js";
import { GitBackupPlanControls } from "./GitBackupPlanControls.js";
import { BackupVersionManager } from "./BackupVersionManager.js";
import { BackupLifecycleFeedback } from "./BackupFeedback.js";

export function BackupBusinessPanel({
  controller,
  route,
  kind,
  onManage,
}: {
  controller: BackupSettingsController;
  route: ReturnType<typeof useGitBackupRouting>;
  kind: BackupKind;
  onManage: () => void;
}) {
  const backup = kind === "git" ? controller.git : controller.providers;
  const connection = kind === "git" ? controller.gitConnection : controller.localConnection;
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `settings.backup.${id}` });
  const selectionMode = Boolean(backup.draft?.providers.selection);
  const selected = [
    ...(backup.draft?.providers.selection?.providerIds ?? []),
    ...(backup.draft?.providers.selection?.accountIds ?? []),
  ];
  const items = backup.state?.providerItems ?? [];
  const selection: BackupSelection | undefined = selectionMode
    ? {
        providerIds: selected.filter((id) =>
          items.some((item) => item.id === id && item.type === "provider"),
        ),
        accountIds: selected.filter((id) =>
          items.some((item) => item.id === id && item.type === "account"),
        ),
      }
    : undefined;
  const setSelection = (ids: string[] | null) => {
    if (!backup.draft) return;
    // 全部 / 固定范围都由同一份策略草稿表示，重读和取消修改不会留下第二份勾选状态。
    backup.setDraft({
      ...backup.draft,
      providers: {
        ...backup.draft.providers,
        selection: ids
          ? {
              providerIds: ids.filter((id) =>
                items.some((item) => item.id === id && item.type === "provider"),
              ),
              accountIds: ids.filter((id) =>
                items.some((item) => item.id === id && item.type === "account"),
              ),
            }
          : null,
      },
    });
  };
  const busy = backup.busy || Boolean(connection.operation);
  return (
    <section className="min-w-0 space-y-3" data-testid={`backup-lifecycle-${kind}`}>
      <BackupLifecycleFeedback backup={backup} />
      <Card size="sm">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-ui-base font-medium">{text("plan")}</h3>
            <Button
              size="sm"
              disabled={
                busy ||
                !backup.state ||
                (kind === "git" && !route.target) ||
                (selectionMode && !selected.length)
              }
              onClick={() => void backup.backup(selection)}
            >
              {text("now")}
            </Button>
          </div>
          <p className="text-ui-caption text-foreground-subtle">
            {text(kind === "git" ? "gitScope" : "providerScope")}
          </p>
          {kind === "git" ? (
            <>
              <GitBackupPlanControls
                connection={connection}
                localEnabled={controller.gitShared.state?.policy.localEnabled ?? false}
                onManage={onManage}
              />
              <GitBackupWorkspaceSelector
                workspaces={connection.availableWorkspaces}
                selected={connection.config?.workspaces ?? []}
                target={route.target}
                busy={busy}
                onSelect={connection.setWorkspaceSelected}
                onBackup={(target) => backup.backup(undefined, target).then(() => {})}
              />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border pb-3">
                <Label className="flex items-center gap-2 font-normal">
                  <Checkbox
                    checked={selectionMode}
                    disabled={busy}
                    onCheckedChange={(value) => setSelection(value === true ? [] : null)}
                  />
                  {text("selectedOnly")}
                </Label>
                {selectionMode ? (
                  items.map((item) => (
                    <Label
                      key={`${item.type}-${item.id}`}
                      className="flex items-center gap-2 break-all font-normal text-ui-caption"
                    >
                      <Checkbox
                        checked={selected.includes(item.id)}
                        disabled={busy}
                        onCheckedChange={(value) =>
                          setSelection(
                            value
                              ? [...selected, item.id]
                              : selected.filter((id) => id !== item.id),
                          )
                        }
                      />
                      {item.label}
                    </Label>
                  ))
                ) : (
                  <span className="text-ui-caption text-foreground-subtle">
                    {text("allProviders")}
                  </span>
                )}
              </div>
              <BackupPolicyControls
                backup={backup}
                connection={connection}
                selection={selection}
                onManage={onManage}
              />
            </>
          )}
          <p className="text-ui-caption text-foreground-subtle">{text("changeOnly")}</p>
          {backup.state?.lastResult ? (
            <div
              className="flex flex-wrap gap-x-4 gap-y-1 text-ui-caption"
              aria-label={text("lastResult")}
            >
              {backup.state.lastResult.results.map((item) => (
                <span key={item.location} className="break-words">
                  {item.location === "local"
                    ? text("local")
                    : item.location === "oss"
                      ? "OSS"
                      : "MinIO"}{" "}
                  ·{" "}
                  {text(
                    item.status === "created"
                      ? "completed"
                      : item.status === "skipped-unchanged"
                        ? "unchanged"
                        : "failed",
                  )}
                  {item.error ? ` · ${item.error}` : ""}
                </span>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
      <BackupVersionManager backup={backup} kind={kind} />
    </section>
  );
}
