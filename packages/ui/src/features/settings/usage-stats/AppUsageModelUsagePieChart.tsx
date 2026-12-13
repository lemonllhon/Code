import { useMemo } from "react";
import type { AppUsageSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { buildAppUsageModelPieChartViewModel } from "./appUsageModelPieChartViewModel.js";
import { UsageModelDistributionCard } from "./UsageModelDistributionCard.js";

export function AppUsageModelUsagePieChart({ snapshot }: { snapshot: AppUsageSnapshot }) {
  const { intl } = useLCodeIntl();
  const { chartData, totalModelTokens } = useMemo(
    () => buildAppUsageModelPieChartViewModel({ intl, snapshot }),
    [intl, snapshot],
  );

  return (
    <UsageModelDistributionCard
      title={intl.formatMessage({ id: "settings.usage.modelChartTitle" })}
      slices={chartData}
      totalTokens={totalModelTokens}
      emptyTitle={intl.formatMessage({ id: "settings.usage.emptyTitle" })}
      emptyDescription={intl.formatMessage({ id: "settings.usage.emptyDescription" })}
    />
  );
}
