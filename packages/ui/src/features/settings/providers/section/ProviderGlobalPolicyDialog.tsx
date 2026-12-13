import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useServices } from "@/shared/hooks/useServices.js";
import {
  Dialog,
  DialogBody,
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
      {/* 使用固定头部 + 独立 DialogBody 滚动，避免外层 grid 挤压 TabsList 产生页签旁孤立竖滚动条。 */}
      <DialogContent className="@container flex h-[min(46rem,calc(100dvh-2rem))] w-[min(56rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0">
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
          <div className="shrink-0 space-y-3 border-b border-border/70 bg-surface/25 px-6 pt-5 pb-4">
            <DialogHeader className="pr-8">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-foreground-subtle [&_svg]:size-4"
                >
                  <ShieldCheck />
                </span>
                <div className="min-w-0">
                  <DialogTitle className="text-ui-lg font-semibold text-foreground">
                    {m("defaults")}
                  </DialogTitle>
                  <DialogDescription className="mt-0.5 text-ui-sm text-foreground-subtle">
                    {m("globalHelp")}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList
                className="flex-wrap rounded-lg border border-border bg-surface p-0.5"
                aria-label={m("defaults")}
              >
                {["trend", "context", "privacy"].map((v) => (
                  <TabsTrigger key={v} value={v}>
                    {m(v)}
                  </TabsTrigger>
                ))}
              </TabsList>
              <div className="rounded-lg border border-border/80 bg-card px-3 py-1.5">
                <ProviderPrivacyControl />
              </div>
            </div>
          </div>
          <DialogBody className="px-6 py-5">
            <TabsContent value="trend" className="mt-0 min-w-0">
              <ProviderGlobalContextHistory currentProviders={currentProviders} />
            </TabsContent>
            {(["context", "privacy"] as const).map((section) => (
              <TabsContent key={section} value={section} className="mt-0 min-w-0">
                {settings ? (
                  <ProviderPolicyEditor
                    key={`${owner.revision}:${section}`}
                    section={section}
                    value={settings.providerExecutionPolicy}
                    onSave={(value) => update({ providerExecutionPolicy: value })}
                  />
                ) : (
                  <p role="status" className="text-ui-sm text-foreground-subtle">
                    {m("loading")}
                  </p>
                )}
              </TabsContent>
            ))}
          </DialogBody>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
