import { useState } from "react";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useServices } from "@/shared/hooks/useServices.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog.js";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs.js";
import { ProviderPolicyEditor } from "./ProviderPolicyEditor.js";
import { ProviderPrivacyControl } from "./ProviderPrivacyControl.js";
import { ProviderGlobalContextHistory } from "./ProviderGlobalContextHistory.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
export function ProviderGlobalPolicyDialog({
  open,
  onOpenChange,
  currentProviders,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentProviders: readonly Pick<ProviderSettingsFormProvider, "providerId" | "providerName">[];
}) {
  const { settings, update } = useSettings();
  const { settingService } = useServices();
  const [owner, setOwner] = useState({ service: settingService, revision: 0 });
  // Host 快照可能已缓存；不能依赖 loading 的空帧来清掉旧 Host 草稿。
  if (owner.service !== settingService)
    setOwner({ service: settingService, revision: owner.revision + 1 });
  const m = useProviderManagementCopy(),
    [tab, setTab] = useState("trend");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="@container grid w-[52rem] grid-cols-1">
        <DialogHeader className="pr-8">
          <DialogTitle>{m("defaults")}</DialogTitle>
          <DialogDescription>{m("globalHelp")}</DialogDescription>
        </DialogHeader>
        <ProviderPrivacyControl />
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <div className="min-w-0 overflow-x-auto">
            <TabsList className="min-w-max" aria-label={m("defaults")}>
              {["trend", "context", "privacy"].map((v) => (
                <TabsTrigger key={v} value={v}>
                  {m(v)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="trend" className="min-w-0">
            <ProviderGlobalContextHistory currentProviders={currentProviders} />
          </TabsContent>
          {(["context", "privacy"] as const).map((section) => (
            <TabsContent key={section} value={section} className="min-w-0">
              {settings ? (
                <ProviderPolicyEditor
                  key={`${owner.revision}:${section}`}
                  section={section}
                  value={settings.providerExecutionPolicy}
                  onSave={(value) => update({ providerExecutionPolicy: value })}
                />
              ) : (
                <p role="status">{m("loading")}</p>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
