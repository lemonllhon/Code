import { useMemo, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select.js";
import { ProviderGlobalPolicyDialog } from "./ProviderGlobalPolicyDialog.js";
import { ProviderPrivacyControl } from "./ProviderPrivacyControl.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import { TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON } from "@lcode/shared";
import type { ModelProviderNavGroup } from "@/settings/model-provider-section/constants.js";
import { ModelProviderSectionNavigation } from "@/settings/model-provider-section/Navigation.js";
import { ProviderDetailFeedbackBoundary } from "@/settings/model-provider-section/ProviderDetailFeedback.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import { useModelSettingsAvailableHeight } from "@/hooks/useModelSettingsAvailableHeight.js";

interface ModelProviderSectionLayoutProps {
  description: string;
  refreshLabel: string;
  loadingLabel: string;
  presetLoading: boolean;
  customLoading: boolean;
  onRefresh: () => void;
  addProviderLabel: string;
  onAddProvider: () => void;
  navigationGroups: ModelProviderNavGroup[];
  selectedNodeKey: string | null;
  onSelectNavItem: (item: ModelProviderNavGroup["items"][number]) => void;
  onReorderProviderIds?: (providerIds: string[]) => Promise<void>;
  reorderableProviderIds?: ReadonlySet<string>;
  children: ReactNode;
}

const EMPTY_REORDERABLE_PROVIDER_IDS: ReadonlySet<string> = new Set();

function shouldShowModelProviderRefreshLoading(params: {
  presetLoading: boolean;
  customLoading: boolean;
}): boolean {
  return params.presetLoading || params.customLoading;
}

export function ModelProviderSectionLayout({
  description,
  refreshLabel,
  loadingLabel,
  presetLoading,
  customLoading,
  onRefresh,
  addProviderLabel,
  onAddProvider,
  navigationGroups,
  selectedNodeKey,
  onSelectNavItem,
  onReorderProviderIds,
  reorderableProviderIds,
  children,
}: ModelProviderSectionLayoutProps) {
  const panelRef = useModelSettingsAvailableHeight();
  const m = useProviderManagementCopy();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [globalOpen, setGlobalOpen] = useState(false);
  const groups = useMemo(
    () =>
      navigationGroups.map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
            (filter !== "enabled" || item.statusActive),
        ),
      })),
    [filter, navigationGroups, query],
  );
  const selectedItem = navigationGroups
    .flatMap((group) => group.items)
    .find((item) => item.key === selectedNodeKey);
  const refreshButtonLoading = shouldShowModelProviderRefreshLoading({
    presetLoading,
    customLoading,
  });

  return (
    <div className="@container/provider-settings min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-ui-caption text-foreground-subtle">{description}</p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ProviderPrivacyControl />
          <Button variant="outline" size="sm" onClick={() => setGlobalOpen(true)}>
            {m("defaults")}
          </Button>
          <SettingsResourceHeaderActions
            onRefresh={onRefresh}
            onNew={onAddProvider}
            refreshing={refreshButtonLoading}
            refreshLabel={refreshButtonLoading ? loadingLabel : refreshLabel}
            newLabel={addProviderLabel}
            newTestId={TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON}
          />
        </div>
      </div>
      {globalOpen ? (
        <ProviderGlobalPolicyDialog
          open={globalOpen}
          onOpenChange={setGlobalOpen}
          currentProviders={navigationGroups.flatMap((group) =>
            group.items.map((item) => ({
              providerId: item.provider.providerId,
              providerName: item.label,
            })),
          )}
        />
      ) : null}

      <div className="overflow-clip rounded-xl border border-border bg-card">
        <div
          // 原 36rem 上限浪费大屏高度；按视口伸缩并保留独立滚动，长内容不会撑高整页。
          ref={panelRef}
          className="grid h-[max(12rem,var(--model-settings-height,calc(100dvh-12rem)))] min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 @min-[48rem]/provider-settings:grid-cols-[208px_minmax(0,1fr)] @min-[48rem]/provider-settings:grid-rows-[minmax(0,1fr)]"
          data-model-provider-split-panel="true"
        >
          <div
            className="min-h-0 min-w-0 overflow-y-auto overscroll-y-contain border-b border-border @min-[48rem]/provider-settings:border-r @min-[48rem]/provider-settings:border-b-0"
            data-model-provider-navigation-scroll="true"
            tabIndex={0}
          >
            <div className="space-y-2 p-2">
              <Input
                aria-label={m("search")}
                placeholder={m("search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <div className="flex items-center gap-2">
                <Select value={filter} onValueChange={setFilter}>
                  <SelectTrigger aria-label={m("all")} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{m("all")}</SelectItem>
                    <SelectItem value="enabled">{m("enabled")}</SelectItem>
                  </SelectContent>
                </Select>
                <div className="min-w-0 flex-1 @min-[48rem]/provider-settings:hidden">
                  <Select
                    value={selectedNodeKey ?? undefined}
                    onValueChange={(key) => {
                      const item = groups
                        .flatMap((group) => group.items)
                        .find((item) => item.key === key);
                      if (item) onSelectNavItem(item);
                    }}
                  >
                    <SelectTrigger aria-label={m("provider")} className="w-full min-w-0">
                      <SelectValue>{selectedItem?.label ?? m("provider")}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {groups
                        .flatMap((group) => group.items)
                        .map((item) => (
                          <SelectItem key={item.key} value={item.key}>
                            {item.label}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
            <div className="hidden @min-[48rem]/provider-settings:block">
              <ModelProviderSectionNavigation
                navigationGroups={groups}
                selectedNodeKey={selectedNodeKey}
                presetLoading={presetLoading}
                customLoading={customLoading}
                onSelectNavItem={onSelectNavItem}
                onReorderProviderIds={onReorderProviderIds}
                reorderableProviderIds={
                  query || filter !== "all"
                    ? EMPTY_REORDERABLE_PROVIDER_IDS
                    : reorderableProviderIds
                }
              />
            </div>
          </div>
          <div className="relative min-h-0 min-w-0">
            <ProviderDetailFeedbackBoundary key={selectedNodeKey ?? "unselected-provider"}>
              {/* 反馈层与内容滚动容器同级，避免内部滚动把反馈带出可见区域。 */}
              <div
                className="h-full min-h-0 min-w-0 overflow-y-auto overscroll-y-contain p-3 pb-12"
                data-model-provider-detail-scroll="true"
                tabIndex={0}
              >
                {children}
              </div>
            </ProviderDetailFeedbackBoundary>
          </div>
        </div>
      </div>
    </div>
  );
}
