import type { GoalAcceptance } from "@lcode/shared";
import type { StrictGoalDraft } from "@/features/conversation/timeline/goalCommandSubmission.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { GoalAcceptanceDialog } from "./GoalAcceptanceDialog.js";
import { parseV4VisibleSlashCommand } from "@/features/conversation/timeline/slashCommands.js";

export function GoalCommandNotice({
  text,
  onStrictSubmit,
}: {
  text: string;
  onStrictSubmit?: (value: GoalAcceptance, draft: StrictGoalDraft) => Promise<boolean>;
}) {
  const { intl } = useLCodeIntl();
  const command = parseV4VisibleSlashCommand(text);
  if (command?.kind === "sendGoalCommand" && onStrictSubmit)
    return (
      <GoalAcceptanceDialog
        key={command.displayText}
        objective={command.objective}
        submit={onStrictSubmit}
      />
    );
  if (command?.kind !== "unsupportedGoal" || command.action !== "strict") return null;
  return (
    <p role="alert" className="px-3 text-ui-base text-destructive">
      {intl.formatMessage({ id: "chat.goal.strictCliOnly" })}
    </p>
  );
}
