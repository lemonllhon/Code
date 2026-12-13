import { useState } from "react";
import { executionSetRepositoryPlans, executionSetResourcePlans } from "@lcode/shared";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import type {
  SidebarExecutionSetEntry,
  SidebarExecutionSetsResult,
} from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { useExecutionSetDetails } from "@/features/worktree/hooks/useExecutionSetDetails.js";
import { useDeleteExecutionSets } from "@/features/worktree/hooks/useDeleteExecutionSets.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { ExecutionSetPreparationDetails } from "@/features/worktree/ExecutionSetPreparationDetails.js";
import { executionSetManagementSessions } from "@/features/worktree/model/executionSetManagement.js";
import { Badge } from "@/components/ui/badge.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { WorktreeExecutionSetRepositories } from "./WorktreeExecutionSetRepositories.js";

/** 协作树只把生命周期交给原工作集 owner，不能逐棵归档或恢复。 */
export function WorktreeExecutionSetManagement({
  entry,
  sets,
  onCreateTask,
}: {
  entry: SidebarExecutionSetEntry;
  sets: SidebarExecutionSetsResult;
  onCreateTask(request: CreateTaskRequest): void;
}) {
  const { snapshot, origin } = entry;
  const sessions = executionSetManagementSessions(snapshot);
  const details = useExecutionSetDetails(entry, sets, true);
  const deletion = useDeleteExecutionSets(sets);
  const confirm = useConfirmDialog();
  const text = useSidebarText();
  const { intl } = useLCodeIntl();
  const [name, setName] = useState(snapshot.name);
  const unavailable =
    !details.available || details.pending || deletion.pending || Boolean(snapshot.deletion);
  const emptyArchived =
    snapshot.status === "archived" &&
    !snapshot.repositories.length &&
    !snapshot.projectUpdate &&
    !snapshot.sessions.length &&
    !snapshot.archiveSessionIds?.length;
  const deleteEmpty = async () => {
    if (
      await confirm({
        title: intl.formatMessage({ id: "settings.worktrees.deleteEmptySet" }),
        description: intl.formatMessage(
          { id: "settings.worktrees.deleteEmptySetHint" },
          { name: snapshot.name },
        ),
        confirmLabel: intl.formatMessage({ id: "settings.worktrees.deleteEmptySet" }),
        cancelLabel: text("cancel"),
        confirmVariant: "destructive",
        showKeyboardHints: false,
        testId: "execution-set-delete-empty-confirm",
      })
    )
      await details.run("deleteEmpty");
  };
  const archive = async () => {
    let acknowledgeIgnoredFiles = false;
    if (
      await confirm({
        title: text("archiveExecutionSet"),
        description: `${snapshot.name}\n${text("archiveSetHint")}`,
        checkbox: {
          label: text("archiveIgnored"),
          onCheckedChange: (value) => {
            acknowledgeIgnoredFiles = value;
          },
        },
        confirmLabel: text("archiveExecutionSet"),
        cancelLabel: text("cancel"),
        showKeyboardHints: false,
        testId: "execution-set-archive-confirm",
      })
    )
      await details.run("archive", undefined, acknowledgeIgnoredFiles);
  };
  return (
    <section
      className="min-w-0 space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-5"
      data-testid="worktree-settings-execution-set"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-base font-medium text-foreground">
          <Badge variant="secondary" className="mr-2">
            {text("worksetLabel")}
          </Badge>
          {snapshot.name} ·{" "}
          {
            (snapshot.deletion
              ? executionSetResourcePlans(snapshot)
              : executionSetRepositoryPlans(snapshot)
            ).length
          }{" "}
          {text("repositories")}
        </p>
        <span role="status">
          <SettingsStatusBadge
            tone={
              snapshot.deletion
                ? snapshot.error
                  ? "destructive"
                  : "warning"
                : snapshot.status === "ready"
                  ? "success"
                  : snapshot.status === "failed"
                    ? "destructive"
                    : "neutral"
            }
            showDot
          >
            {snapshot.deletion
              ? text(snapshot.error ? "deletionIncomplete" : "executionSetDeleting")
              : text(`executionSetStatus_${snapshot.status}`)}
          </SettingsStatusBadge>
        </span>
      </div>
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.worktrees.executionSetHint" })}
      </p>
      <section className="space-y-2 text-ui-sm" data-testid="worktree-settings-set-sessions">
        <h3 className="font-medium text-foreground">
          {text("associatedChats")} ·{" "}
          {intl.formatMessage({ id: "worktree.set.chatCount" }, { count: sessions.length })}
        </h3>
        <ul className="max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-border/70 bg-surface/40 p-2.5">
          {sessions.map((session) => (
            <li key={session.sessionId} className="flex min-w-0 items-start gap-2">
              <span className="min-w-0 flex-1 break-all font-mono">{session.sessionId}</span>
              <span className="shrink-0 text-foreground-subtle">
                {text(`chat_${session.status}`)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <WorktreeExecutionSetRepositories snapshot={snapshot} views={details.views} />
      <label className="block space-y-1.5 text-ui-sm font-medium text-foreground">
        <span>{text("renameExecutionSet")}</span>
        <Input
          value={name}
          maxLength={120}
          disabled={unavailable}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={unavailable || snapshot.status !== "ready"}
          onClick={() =>
            onCreateTask({
              targetWorkspace: origin,
              createSource: "project",
              executionSetId: snapshot.id,
            })
          }
        >
          {text("newChat")}
        </Button>
        <Button
          variant="outline"
          disabled={unavailable || !name.trim() || name.trim() === snapshot.name}
          onClick={() => void details.run("rename", name.trim())}
        >
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        {snapshot.projectUpdate ||
        ["preflighting", "preparing", "failed"].includes(snapshot.status) ? (
          <Button
            variant="outline"
            disabled={unavailable}
            onClick={() => void details.run("retry")}
          >
            {text("retryExecutionSet")}
          </Button>
        ) : null}
        {["archived", "restoring"].includes(snapshot.status) ? (
          <Button
            variant="outline"
            disabled={unavailable}
            onClick={() => void details.run("restore")}
          >
            {text("restoreExecutionSet")}
          </Button>
        ) : (
          <Button variant="outline" disabled={unavailable} onClick={() => void archive()}>
            {text("archiveExecutionSet")}
          </Button>
        )}
        {deletion.available(entry) ? (
          <Button
            variant="destructive"
            className="sm:ml-auto"
            disabled={details.pending || deletion.pending}
            onClick={() => void deletion.run([entry])}
          >
            {text(snapshot.deletion ? "retryDeleteExecutionSet" : "deleteExecutionSet")}
          </Button>
        ) : null}
        {emptyArchived && details.canDeleteEmpty ? (
          <Button variant="destructive" disabled={unavailable} onClick={() => void deleteEmpty()}>
            {intl.formatMessage({ id: "settings.worktrees.deleteEmptySet" })}
          </Button>
        ) : null}
      </div>
      {details.error || snapshot.error ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {details.error || snapshot.error}
        </SettingsNotice>
      ) : null}
      {deletion.error ? (
        <SettingsNotice
          tone="destructive"
          surface="inset"
          role="alert"
          className="whitespace-pre-line"
        >
          {deletion.error}
        </SettingsNotice>
      ) : null}
      {(
        snapshot.preflightFailures ?? (snapshot.preflightFailure ? [snapshot.preflightFailure] : [])
      ).map((failure) => (
        <SettingsNotice
          key={`${failure.memberId}:${failure.sourcePath}`}
          tone="destructive"
          surface="inset"
          role="alert"
        >
          <span className="font-mono">{failure.sourcePath}</span>: {failure.error}
        </SettingsNotice>
      ))}
      <ExecutionSetPreparationDetails snapshot={snapshot} />
    </section>
  );
}
