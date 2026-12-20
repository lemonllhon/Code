import { ChevronDownIcon } from "lucide-react";
import {
  LCODE_AGENT_PROVIDER,
  getLCodeAgentAvailableModes,
  type TeamPermissionMode,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  getModeOptionDescriptionMessageId,
  getModeOptionDisplayLabel,
  resolveModeOptionIcon,
} from "@/features/composer/toolbar/ToolbarDisplay.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

const ORDERED_MODES: readonly TeamPermissionMode[] = ["plan", "build", "edit", "yolo"];

export function TeamPermissionModeSelect({
  value,
  disabled,
  onChange,
}: {
  value: TeamPermissionMode;
  disabled?: boolean;
  onChange: (mode: TeamPermissionMode) => void;
}) {
  const { intl } = useLCodeIntl();
  const available = getLCodeAgentAvailableModes();
  const modeById = new Map(available.map((item) => [item.id, item] as const));
  const current = modeById.get(value) ?? modeById.get("build")!;
  const CurrentIcon = resolveModeOptionIcon(current.id);
  const labelFor = (modeId: TeamPermissionMode) => {
    const found = modeById.get(modeId);
    return getModeOptionDisplayLabel(intl, LCODE_AGENT_PROVIDER, {
      value: modeId,
      name: found?.name ?? modeId,
    });
  };

  return (
    <DropdownMenu>
      <ControlHintTooltip title={intl.formatMessage({ id: "chat.toolbar.mode.label" })}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            data-testid="team-permission-mode-trigger"
            data-permission-mode={value}
            className={cn(
              "h-8 shrink-0 gap-1.5 rounded-lg px-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover hover:text-foreground",
              value === "yolo" &&
                "bg-warning/15 text-warning hover:bg-warning/20 hover:text-warning",
            )}
          >
            <CurrentIcon className="size-3.5 shrink-0" />
            <span>{labelFor(value)}</span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={6} className="w-64">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next === "plan" || next === "build" || next === "edit" || next === "yolo") {
              onChange(next);
            }
          }}
        >
          {ORDERED_MODES.map((modeId, index) => {
            const ModeIcon = resolveModeOptionIcon(modeId);
            const descriptionId = getModeOptionDescriptionMessageId(LCODE_AGENT_PROVIDER, {
              value: modeId,
            });
            return (
              <div key={modeId}>
                {index === 1 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuRadioItem
                  value={modeId}
                  data-testid={`team-permission-mode-item-${modeId}`}
                  className="min-h-12 items-start gap-3 py-2"
                >
                  <ModeIcon className="mt-0.5 size-4 shrink-0" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span>{labelFor(modeId)}</span>
                    {descriptionId ? (
                      <span className="text-ui-xs text-foreground-subtle">
                        {intl.formatMessage({ id: descriptionId })}
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuRadioItem>
              </div>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
