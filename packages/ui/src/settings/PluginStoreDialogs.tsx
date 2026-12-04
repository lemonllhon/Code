import type { LCodePluginMarketplaceSummary } from "@lcode/shared";
import { AddMarketplaceSourceDialog } from "@/settings/AddMarketplaceSourceDialog.js";
import { PluginCatalogRemoveDialog } from "@/settings/PluginCatalogRemoveDialog.js";
import { PluginStoreSourcesDialog } from "@/settings/PluginStoreSourcesDialog.js";
import { PluginUninstallConfirmDialog } from "@/settings/PluginUninstallConfirmDialog.js";

export interface PluginStoreDialogsProps {
  uninstallOpen: boolean;
  uninstallPluginName: string;
  uninstalling: boolean;
  onCancelUninstall: () => void;
  onConfirmUninstall: () => void;
  removalPluginName: string | null;
  removalError: string | null;
  onCancelRemoval: () => void;
  onConfirmRemoval: () => void;
  sourcesOpen: boolean;
  onSourcesOpenChange: (open: boolean) => void;
  marketplaces: LCodePluginMarketplaceSummary[];
  onUpdateMarketplace: (marketplace: string) => void;
  onRemoveMarketplace: (marketplace: string) => void;
  addSourceOpen: boolean;
  onAddSourceOpenChange: (open: boolean) => void;
  onAddMarketplace: (source: string) => Promise<boolean>;
  onClearAddError: () => void;
  addMarketplaceError: string | null;
  isRemoteTarget: boolean;
  operationId: string | null;
}

export function PluginStoreDialogs({
  uninstallOpen,
  uninstallPluginName,
  uninstalling,
  onCancelUninstall,
  onConfirmUninstall,
  removalPluginName,
  removalError,
  onCancelRemoval,
  onConfirmRemoval,
  sourcesOpen,
  onSourcesOpenChange,
  marketplaces,
  onUpdateMarketplace,
  onRemoveMarketplace,
  addSourceOpen,
  onAddSourceOpenChange,
  onAddMarketplace,
  onClearAddError,
  addMarketplaceError,
  isRemoteTarget,
  operationId,
}: PluginStoreDialogsProps) {
  return (
    <>
      <PluginUninstallConfirmDialog
        open={uninstallOpen}
        pluginName={uninstallPluginName}
        pending={uninstalling}
        onCancel={onCancelUninstall}
        onConfirm={onConfirmUninstall}
      />
      {removalPluginName !== null ? (
        <PluginCatalogRemoveDialog
          pluginName={removalPluginName}
          pending={operationId !== null}
          error={removalError}
          onCancel={onCancelRemoval}
          onConfirm={onConfirmRemoval}
        />
      ) : null}
      <PluginStoreSourcesDialog
        open={sourcesOpen}
        onOpenChange={onSourcesOpenChange}
        marketplaces={marketplaces}
        onUpdateMarketplace={onUpdateMarketplace}
        onRemoveMarketplace={onRemoveMarketplace}
        operationId={operationId}
      />
      <AddMarketplaceSourceDialog
        open={addSourceOpen}
        onOpenChange={onAddSourceOpenChange}
        onAddMarketplace={onAddMarketplace}
        onClearError={onClearAddError}
        operationId={operationId}
        error={addMarketplaceError}
        isRemoteTarget={isRemoteTarget}
      />
    </>
  );
}
