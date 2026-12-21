import { redactFeedbackText } from "@lcode/shared";
/**
 * 构建任务反馈的 description 文本模版
 * 所有展示文本通过 formatMessage 实现 i18n
 */
export function buildTaskFeedbackDescription({
  taskTitle,
  taskId,
  taskSessionPath,
  taskLogPath,
  formatMessage,
}: {
  taskTitle: string;
  taskId?: string;
  workspacePath: string;
  taskSessionPath?: string | null;
  taskLogPath?: string | null;
  formatMessage: (id: string, values?: Record<string, string>) => string;
}) {
  return redactFeedbackText(
    [
      formatMessage("feedback.submit.template.section.taskHeading"),
      "",
      formatMessage("feedback.submit.template.section.taskInfo"),
      formatMessage("feedback.submit.template.section.taskTitle", { title: taskTitle }),
      taskId ? formatMessage("feedback.submit.template.section.taskId", { id: taskId }) : null,
      // 任务模板会进入公开工单，挂载点和自定义目录无法仅靠用户主目录规则识别。
      formatMessage("feedback.submit.template.section.taskWorkspace", { path: "[USER_PATH]" }),
      taskSessionPath
        ? formatMessage("feedback.submit.template.section.taskSessionPath", {
            path: "[USER_PATH]",
          })
        : null,
      taskLogPath
        ? formatMessage("feedback.submit.template.section.taskLogPath", { path: "[USER_PATH]" })
        : null,
      "",
      formatMessage("feedback.submit.template.section.problem"),
      formatMessage("feedback.submit.template.section.supplement"),
      "",
      formatMessage("feedback.submit.template.section.expectedResult"),
      formatMessage("feedback.submit.template.section.supplement"),
    ]
      .filter((line): line is string => line != null)
      .join("\n"),
  );
}
