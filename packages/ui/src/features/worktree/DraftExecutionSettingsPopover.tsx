import { Settings2Icon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ProjectExecutionPolicySettings } from "./ExecutionPolicySettings.js";

export function DraftExecutionSettingsPopover({
  workspacePath,
  workspaceIdentity,
  showEnvironmentPolicy,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  showEnvironmentPolicy: boolean;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto shrink-0"
          aria-label={intl.formatMessage({ id: "worktree.projectSettings" })}
          data-testid="project-execution-settings"
        >
          <Settings2Icon className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-testid="draft-execution-settings-popover"
        side="top"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="w-96 max-w-[calc(100vw-1.5rem)] max-h-(--radix-popover-content-available-height) overflow-y-auto"
      >
        <ProjectExecutionPolicySettings
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          compact
          showEnvironmentPolicy={showEnvironmentPolicy}
        />
      </PopoverContent>
    </Popover>
  );
}
