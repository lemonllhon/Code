import { Award, CalendarCheck, Clock, Coins, Flame } from "lucide-react";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  UsageLifetimeSummaryCard,
  type UsageLifetimeSummaryItem,
} from "./UsageDashboardPrimitives.js";
import {
  formatSummaryCompactTokenUsage,
  formatUsageDays,
  formatUsageDuration,
} from "./UsageStatsUiParts.js";

export function ProviderUsageOverview({ snapshot }: { snapshot: ProviderUsageSnapshot | null }) {
  const { intl, locale } = useLCodeIntl();
  const activity = snapshot?.activity;
  const unknown = intl.formatMessage({ id: "settings.oauthUsage.unknown" });
  const token = (value: number | undefined) =>
    value === undefined
      ? "--"
      : snapshot!.summary.requestCount && !snapshot!.summary.knownUsageRequests
        ? unknown
        : formatSummaryCompactTokenUsage(locale, value);
  const days = (value: number | undefined) =>
    value === undefined ? "--" : formatUsageDays(value, intl, locale);

  const items: UsageLifetimeSummaryItem[] = [
    {
      id: "lifetimeTokens",
      icon: <Coins />,
      label: intl.formatMessage({ id: "settings.oauthUsage.lifetimeTokens" }),
      value: token(snapshot?.summary.totalTokens),
    },
    {
      id: "lifetimePeakTokens",
      icon: <Flame />,
      label: intl.formatMessage({ id: "settings.usage.lifetimePeakTokens" }),
      value: token(activity?.peakDayTokens),
    },
    {
      id: "longestSession",
      icon: <Clock />,
      label: intl.formatMessage({ id: "settings.usage.longestSession" }),
      value:
        activity === undefined
          ? "--"
          : activity.longestSessionMs === null
            ? unknown
            : formatUsageDuration(activity.longestSessionMs, intl),
    },
    {
      id: "currentStreak",
      icon: <CalendarCheck />,
      label: intl.formatMessage({ id: "settings.usage.currentStreak" }),
      value: days(activity?.currentStreakDays),
    },
    {
      id: "longestStreak",
      icon: <Award />,
      label: intl.formatMessage({ id: "settings.usage.longestStreak" }),
      value: days(activity?.longestStreakDays),
    },
  ];

  return (
    <UsageLifetimeSummaryCard
      testId="oauth-lifetime-summary"
      items={items}
      footnote={intl.formatMessage({ id: "settings.oauthUsage.lifetimeScope" })}
    />
  );
}
