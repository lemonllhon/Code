import type { MouseEvent } from "react";
import { ChevronDown, UploadCloud } from "lucide-react";
import type { RemoteTarget } from "@lcode/shared";
import type {
  IMcpSyncService,
  IPluginSyncService,
  ISkillSyncService,
  ILCodeAgentService,
} from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { RemoteMcpSyncDialog } from "./RemoteMcpSyncDialog.js";
import { RemotePluginSyncDialog } from "./RemotePluginSyncDialog.js";
import { RemoteSkillSyncDialog } from "./RemoteSkillSyncDialog.js";

export {
  isRemoteSyncPreflightTimeoutError,
  runRemoteSyncPreflightWithTimeout,
  shouldShowRemoteSyncActions,
  shouldStartRemoteSyncOperation,
  useRemoteSyncDialogIntent,
} from "./remoteSyncShared.js";

export function RemoteSyncMenuItems({
  canSyncSkills,
  canSyncMcp,
  canSyncPlugins = false,
  onOpenSkillSync,
  onOpenMcpSync,
  onOpenPluginSync,
  stopMouseDownPropagation = false,
  mcpDisabled = false,
}: {
  canSyncSkills: boolean;
  canSyncMcp: boolean;
  canSyncPlugins?: boolean;
  onOpenSkillSync: () => void;
  onOpenMcpSync: () => void;
  onOpenPluginSync?: () => void;
  stopMouseDownPropagation?: boolean;
  mcpDisabled?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const handleMouseDown = stopMouseDownPropagation
    ? (event: MouseEvent) => {
        event.stopPropagation();
      }
    : undefined;

  return (
    <>
      {canSyncSkills ? (
        <DropdownMenuItem onMouseDown={handleMouseDown} onSelect={onOpenSkillSync}>
          <UploadCloud className="size-3.5" />
          {intl.formatMessage({ id: "settings.skills.remoteSync.open" })}
        </DropdownMenuItem>
      ) : null}
      {canSyncMcp ? (
        <DropdownMenuItem
          disabled={mcpDisabled}
          onMouseDown={handleMouseDown}
          onSelect={onOpenMcpSync}
        >
          <UploadCloud className="size-3.5" />
          {intl.formatMessage({ id: "settings.mcp.remoteSync.open" })}
        </DropdownMenuItem>
      ) : null}
      {canSyncPlugins ? (
        <DropdownMenuItem onMouseDown={handleMouseDown} onSelect={onOpenPluginSync}>
          <UploadCloud className="size-3.5" />
          {intl.formatMessage({ id: "settings.plugins.remoteSync.open" })}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

export function RemoteSyncDropdownButton({
  canSyncSkills,
  canSyncMcp,
  canSyncPlugins = false,
  mcpDisabled = false,
  onOpenSkillSync,
  onOpenMcpSync,
  onOpenPluginSync,
}: {
  canSyncSkills: boolean;
  canSyncMcp: boolean;
  canSyncPlugins?: boolean;
  mcpDisabled?: boolean;
  onOpenSkillSync: () => void;
  onOpenMcpSync: () => void;
  onOpenPluginSync?: () => void;
}) {
  const { intl } = useLCodeIntl();

  if (!canSyncSkills && !canSyncMcp && !canSyncPlugins) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="secondary" size="sm" className="gap-1">
          <UploadCloud className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.remoteSync.open" })}
          <ChevronDown className="size-3.5 text-foreground-subtle" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <RemoteSyncMenuItems
          canSyncSkills={canSyncSkills}
          canSyncMcp={canSyncMcp}
          canSyncPlugins={canSyncPlugins}
          mcpDisabled={mcpDisabled}
          onOpenSkillSync={onOpenSkillSync}
          onOpenMcpSync={onOpenMcpSync}
          onOpenPluginSync={onOpenPluginSync}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RemoteSyncDialogs({
  canSyncSkills,
  canSyncMcp,
  canSyncPlugins = false,
  skillOpen,
  mcpOpen,
  pluginOpen = false,
  onSkillOpenChange,
  onMcpOpenChange,
  onPluginOpenChange,
  localSkillSyncService,
  remoteSkillSyncService,
  localMcpSyncService,
  remoteMcpSyncService,
  localPluginSyncService,
  remotePluginSyncService,
  localLCodeAgentService,
  remoteLCodeAgentService,
  remoteTarget,
  skillWorkspacePath,
  mcpWorkspacePath,
  pluginWorkspacePath,
  pluginLocalWorkspacePath,
  mcpLocalWorkspacePath,
  workspaceIdentity,
  onSkillsSynced,
  onMcpSynced,
  onPluginsSynced,
}: {
  canSyncSkills: boolean;
  canSyncMcp: boolean;
  canSyncPlugins?: boolean;
  skillOpen: boolean;
  mcpOpen: boolean;
  pluginOpen?: boolean;
  onSkillOpenChange: (open: boolean) => void;
  onMcpOpenChange: (open: boolean) => void;
  onPluginOpenChange?: (open: boolean) => void;
  localSkillSyncService?: ISkillSyncService | null;
  remoteSkillSyncService?: ISkillSyncService | null;
  localMcpSyncService?: IMcpSyncService | null;
  remoteMcpSyncService?: IMcpSyncService | null;
  localPluginSyncService?: IPluginSyncService | null;
  remotePluginSyncService?: IPluginSyncService | null;
  localLCodeAgentService?: ILCodeAgentService | null;
  remoteLCodeAgentService?: ILCodeAgentService | null;
  remoteTarget?: RemoteTarget | null;
  skillWorkspacePath: string;
  mcpWorkspacePath: string;
  pluginWorkspacePath?: string;
  pluginLocalWorkspacePath?: string;
  mcpLocalWorkspacePath?: string;
  workspaceIdentity?: string;
  onSkillsSynced: () => Promise<void> | void;
  onMcpSynced: () => Promise<void> | void;
  onPluginsSynced?: () => Promise<void> | void;
}) {
  const skillDialogProps =
    canSyncSkills && skillOpen && remoteTarget && localSkillSyncService && remoteSkillSyncService
      ? {
          localSkillSyncService,
          remoteSkillSyncService,
          remoteTarget,
        }
      : null;
  const mcpDialogProps =
    canSyncMcp && mcpOpen && remoteTarget && localMcpSyncService && remoteMcpSyncService
      ? {
          localMcpSyncService,
          remoteMcpSyncService,
          remoteTarget,
        }
      : null;
  const pluginDialogProps =
    canSyncPlugins &&
    pluginOpen &&
    remoteTarget &&
    localPluginSyncService &&
    remotePluginSyncService
      ? {
          localPluginSyncService,
          remotePluginSyncService,
          remoteTarget,
        }
      : null;

  return (
    <>
      {skillDialogProps ? (
        <RemoteSkillSyncDialog
          open={skillOpen}
          onOpenChange={onSkillOpenChange}
          localSkillSyncService={skillDialogProps.localSkillSyncService}
          remoteSkillSyncService={skillDialogProps.remoteSkillSyncService}
          remoteTarget={skillDialogProps.remoteTarget}
          workspacePath={skillWorkspacePath}
          workspaceIdentity={workspaceIdentity}
          onSynced={onSkillsSynced}
        />
      ) : null}
      {mcpDialogProps ? (
        <RemoteMcpSyncDialog
          open={mcpOpen}
          onOpenChange={onMcpOpenChange}
          localMcpSyncService={mcpDialogProps.localMcpSyncService}
          remoteMcpSyncService={mcpDialogProps.remoteMcpSyncService}
          remoteTarget={mcpDialogProps.remoteTarget}
          workspacePath={mcpWorkspacePath}
          localWorkspacePath={mcpLocalWorkspacePath}
          onSynced={onMcpSynced}
        />
      ) : null}
      {pluginDialogProps ? (
        <RemotePluginSyncDialog
          open={pluginOpen}
          onOpenChange={onPluginOpenChange ?? (() => {})}
          localPluginSyncService={pluginDialogProps.localPluginSyncService}
          remotePluginSyncService={pluginDialogProps.remotePluginSyncService}
          localLCodeAgentService={localLCodeAgentService}
          remoteLCodeAgentService={remoteLCodeAgentService}
          remoteTarget={pluginDialogProps.remoteTarget}
          localWorkspacePath={pluginLocalWorkspacePath}
          workspacePath={pluginWorkspacePath ?? mcpWorkspacePath}
          workspaceIdentity={workspaceIdentity}
          onSynced={onPluginsSynced ?? (() => {})}
        />
      ) : null}
    </>
  );
}
