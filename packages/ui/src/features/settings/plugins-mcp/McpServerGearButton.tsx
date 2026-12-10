import { Settings } from "lucide-react";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function McpServerGearButton({ name, onClick }: { name: string; onClick: () => void }) {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "settings.mcp.editServer" }, { name });
  return (
    <TooltipButton
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      hint={label}
      onClick={onClick}
    >
      <Settings className="size-4" aria-hidden="true" />
    </TooltipButton>
  );
}
