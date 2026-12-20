import { useCallback } from "react";
import type { TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function useDispatchLabels() {
  const { intl } = useLCodeIntl();
  return useCallback(
    (id: string, values?: Record<string, string | number>) =>
      intl.formatMessage({ id: "chat.orchestration." + id }, values),
    [intl],
  );
}

export function buildPlanSummaryText(plan: TaskOrchestration): string {
  const tasks = plan.stages.flat();
  return tasks.map((task, idx) => `${idx + 1}. ${task.task.trim() || task.id}`).join("\n");
}
