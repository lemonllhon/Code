import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";

/**
 * 单任务彻底删除二次确认框的结构化描述：
 * 将待删除任务名称、不可恢复危险警告与不影响源码/项目的安全边界分层呈现，
 * 避免长任务标题与说明文案以同色同字重混排导致误读。
 */
export function PermanentTaskDeleteDescription({ title }: { title: string }) {
  const sidebarText = useSidebarText();
  return (
    <div className="flex flex-col gap-3 pt-1">
      <div
        data-testid="permanent-delete-task-target"
        className="flex flex-col gap-1 rounded-lg border border-border bg-surface/65 px-3 py-2"
      >
        <span className="text-ui-xs font-medium text-foreground-subtle">
          {sidebarText("deleteTaskTargetLabel")}
        </span>
        <span
          className="line-clamp-2 text-ui-base font-semibold text-foreground [overflow-wrap:anywhere]"
          title={title}
        >
          {title}
        </span>
      </div>
      <p
        data-testid="permanent-delete-task-warning"
        className="text-ui-base leading-6 text-foreground"
      >
        {sidebarText("deleteTaskWarningPrefix")}
        <span className="font-semibold text-destructive">
          {sidebarText("deleteTaskWarningPermanent")}
        </span>
        {sidebarText("deleteTaskWarningMiddle")}
        <span className="font-semibold text-destructive">
          {sidebarText("deleteTaskWarningIrreversible")}
        </span>
        {sidebarText("deleteTaskWarningSuffix")}
      </p>
      <p
        data-testid="permanent-delete-task-safe-scope"
        className="border-t border-border/70 pt-2 text-ui-sm leading-5 text-foreground-subtle"
      >
        {sidebarText("deleteTaskSafeScope")}
      </p>
    </div>
  );
}
