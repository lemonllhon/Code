import { Settings } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function McpServerGearButton({ name, onClick }: { name: string; onClick: () => void }) {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "settings.mcp.editServer" }, { name });
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Settings className="size-4" aria-hidden="true" />
    </Button>
  );
}
