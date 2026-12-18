import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { ModelSelectionView } from "@lcode/services";
import type { PassiveModelHealthBadge } from "@lcode/shared";

type ModelSelectionProviderView = ModelSelectionView["providers"][number];
import { cn } from "@/shared/lib/utils.js";
import { readCachedOAuthChannelEntries } from "@/features/settings/providers/hooks/providerQuotaCache.js";
import {
  useCachedProviderQuotaBadge,
  useCachedQuotaVersion,
  useOnDemandProviderQuota,
  type QuotaTargetProvider,
} from "@/features/settings/providers/hooks/useProviderQuotaPresentation.js";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  findModelQuotaBadge,
  formatQuotaResetCountdown,
  type CompactQuotaBadge,
} from "@/features/settings/providers/hooks/providerQuotaSummary.js";
import {
  ensurePassiveModelHealthSnapshot,
  getPassiveHealthVersion,
  readCachedPassiveModelHealth,
  subscribePassiveHealth,
} from "@/features/settings/providers/hooks/passiveModelHealthCache.js";

export interface ModelSelectQuotaGroupRef {
  readonly key: string;
  readonly providerId?: string;
}

export interface ModelSelectQuotaItemRef {
  readonly value: string;
  readonly modelId?: string;
}

export interface ModelSelectQuotaDecorators {
  renderGroupBadge(group: ModelSelectQuotaGroupRef): ReactNode;
  renderSubmenuHeader(group: ModelSelectQuotaGroupRef): ReactNode;
  renderItemBadge(group: ModelSelectQuotaGroupRef, item: ModelSelectQuotaItemRef): ReactNode;
}

function ProviderQuotaPill({
  badge,
  className,
  testId,
}: {
  badge: CompactQuotaBadge;
  className?: string;
  testId?: string;
}) {
  const toneClass =
    badge.severity === "danger"
      ? "bg-destructive/15 text-destructive"
      : badge.severity === "warning"
        ? "bg-warning/15 text-warning"
        : "bg-surface text-foreground-subtle";
  const primaryClass =
    badge.severity === "normal" ? "font-semibold text-foreground" : "font-semibold text-current";

  return (
    <span
      data-testid={testId}
      data-quota-severity={badge.severity}
      title={badge.text}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px text-ui-xs leading-normal tabular-nums",
        toneClass,
        className,
      )}
    >
      {badge.prefix ? <span className="font-sans font-normal">{badge.prefix}</span> : null}
      <span className={cn("font-mono", primaryClass)}>{badge.primary}</span>
      {badge.countBadge ? <span className="font-sans font-normal">{badge.countBadge}</span> : null}
    </span>
  );
}

/** 一级供应商行被动缓存微标：仅读取客户端内存缓存，绝不主动发全量网络请求。 */
export function PassiveProviderQuotaPill({
  provider,
  className,
  testId,
}: {
  provider: QuotaTargetProvider | null | undefined;
  className?: string;
  testId?: string;
}) {
  const badge = useCachedProviderQuotaBadge(provider);
  if (!badge) return null;
  return <ProviderQuotaPill badge={badge} className={className} testId={testId} />;
}

/** 二级模型子菜单顶部摘要条：仅在当前单个供应商展开时按需拉取（复用 Host 60s 缓存）。 */
function ModelSelectProviderQuotaHeader({ provider }: { provider: ModelSelectionProviderView }) {
  const services = useOptionalServices();
  const { intl, locale } = useLCodeIntl();
  const state = useOnDemandProviderQuota(provider, { enabled: true });
  useEffect(() => {
    ensurePassiveModelHealthSnapshot(services?.usageStatsService);
  }, [services?.usageStatsService]);
  const badge = state.badge;
  if (!badge) return null;
  const resetText = formatQuotaResetCountdown(badge.resetAt, locale);

  return (
    <div
      data-testid={`model-select-quota-header-${provider.providerId}`}
      className="mb-1 flex flex-wrap items-center justify-between gap-2 border-b border-border px-2 py-1.5 text-ui-xs text-foreground-subtle"
    >
      <span className="inline-flex items-center gap-1.5">
        <span>{intl.formatMessage({ id: "chat.tokenUsageStatusBar.quota" })}</span>
        <ProviderQuotaPill badge={badge} />
      </span>
      {resetText ? <span className="shrink-0">{resetText}</span> : null}
    </div>
  );
}

/** 零 Token 被动模型健康微圆点：仅基于真实历史调用，无调用时完全隐藏。 */
export function PassiveModelHealthDot({
  health,
  testId,
}: {
  health: PassiveModelHealthBadge;
  testId?: string;
}) {
  const { intl } = useLCodeIntl();
  if (health.status === "unknown") return null;
  const rate = health.successRate == null ? 0 : Math.round(health.successRate * 100);
  const baseText =
    health.requestCount === 0 && health.cooldownUntil
      ? intl.formatMessage({ id: "model.health.cooldown" })
      : intl.formatMessage(
          { id: `model.health.${health.status}` },
          {
            rate,
            calls: health.requestCount,
            rateLimited: health.rateLimitedCount,
          },
        );
  const ttftSuffix =
    health.avgTtftMs != null
      ? intl.formatMessage({ id: "model.health.ttft" }, { ms: health.avgTtftMs })
      : "";
  const dotClass =
    health.status === "unhealthy"
      ? "bg-destructive"
      : health.status === "degraded"
        ? "bg-warning"
        : "bg-emerald-500";
  return (
    <span
      data-testid={testId}
      data-model-health={health.status}
      title={`${baseText}${ttftSuffix}`}
      aria-label={`${baseText}${ttftSuffix}`}
      className={cn("inline-block size-2 shrink-0 rounded-full", dotClass)}
    />
  );
}

/** 模型行极简微标：组合被动健康圆点与显式声明的模型级额度池。 */
function ModelSelectItemQuotaBadge({
  provider,
  modelId,
}: {
  provider: ModelSelectionProviderView;
  modelId: string;
}) {
  const services = useOptionalServices();
  const { locale } = useLCodeIntl();
  useCachedQuotaVersion();
  const usageStatsService = services?.usageStatsService;
  useSyncExternalStore(
    useCallback(
      (listener) => subscribePassiveHealth(usageStatsService, listener),
      [usageStatsService],
    ),
    () => getPassiveHealthVersion(usageStatsService),
    () => 0,
  );
  const health = readCachedPassiveModelHealth(usageStatsService, provider.providerId, modelId);
  const quotaBadge =
    provider.config.access?.type === "oauth-account"
      ? findModelQuotaBadge(
          readCachedOAuthChannelEntries(
            services?.providerAccountService,
            provider.config.access.channelId,
          ),
          modelId,
          locale,
        )
      : null;
  if (health.status === "unknown" && !quotaBadge) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <PassiveModelHealthDot
        health={health}
        testId={`model-select-item-health-${provider.providerId}-${modelId}`}
      />
      {quotaBadge ? (
        <ProviderQuotaPill
          badge={quotaBadge}
          testId={`model-select-item-quota-${provider.providerId}-${modelId}`}
        />
      ) : null}
    </span>
  );
}

export function createModelSelectQuotaDecorators(
  view: ModelSelectionView | null | undefined,
): ModelSelectQuotaDecorators | undefined {
  if (!view?.providers.length) return undefined;
  const byId = new Map(view.providers.map((provider) => [provider.providerId, provider]));
  const resolveProvider = (group: ModelSelectQuotaGroupRef) =>
    group.providerId ? byId.get(group.providerId) : undefined;
  return {
    renderGroupBadge(group) {
      const provider = resolveProvider(group);
      if (!provider) return null;
      return (
        <PassiveProviderQuotaPill
          provider={provider}
          className="ml-auto"
          testId={`model-select-group-quota-${provider.providerId}`}
        />
      );
    },
    renderSubmenuHeader(group) {
      const provider = resolveProvider(group);
      if (!provider) return null;
      return <ModelSelectProviderQuotaHeader provider={provider} />;
    },
    renderItemBadge(group, item) {
      const provider = resolveProvider(group);
      if (!provider || !item.modelId) return null;
      return <ModelSelectItemQuotaBadge provider={provider} modelId={item.modelId} />;
    },
  };
}
