import { AppUsagePanel } from "./AppUsagePanel.js";
import { ProviderUsagePanel } from "./ProviderUsagePanel.js";
import { UsageModelAliasesEditor } from "./UsageModelAliasesEditor.js";

export type UsageStatsSectionTab = "app" | "oauth";

export function UsageStatsSection({ activeTab }: { activeTab: UsageStatsSectionTab }) {
  // 模型统计别名属于辅助配置，收置于主统计视图下方，避免打断首屏指标、图表与额度浏览。
  const editor = <UsageModelAliasesEditor />;
  if (activeTab === "app") {
    return (
      <section data-testid="api-usage-panel" className="min-w-0 space-y-5">
        <AppUsagePanel />
        {editor}
      </section>
    );
  }
  return (
    <div className="min-w-0 space-y-5">
      <ProviderUsagePanel />
      {editor}
    </div>
  );
}
