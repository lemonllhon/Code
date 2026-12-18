import { useCallback, useEffect, useState } from "react";
import { Globe, Save } from "lucide-react";
import {
  DEFAULT_WEBSEARCH_FALLBACK_CONFIG,
  isWebSearchFallbackUsable,
  type WebSearchFallbackConfig,
  type WebSearchFallbackProvider,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { SettingsGroupCard } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

const PROVIDER_OPTIONS: ReadonlyArray<{
  value: WebSearchFallbackProvider;
  labelId: string;
}> = [
  { value: "none", labelId: "settings.webSearchFallback.providerNone" },
  { value: "search1api", labelId: "settings.webSearchFallback.providerSearch1api" },
  { value: "tavily", labelId: "settings.webSearchFallback.providerTavily" },
  { value: "exa", labelId: "settings.webSearchFallback.providerExa" },
  { value: "searxng", labelId: "settings.webSearchFallback.providerSearxng" },
];

export interface WebSearchFallbackCardViewProps {
  config?: WebSearchFallbackConfig;
  onSave: (next: WebSearchFallbackConfig) => Promise<void>;
}

export function WebSearchFallbackCardView({ config, onSave }: WebSearchFallbackCardViewProps) {
  const { intl } = useLCodeIntl();
  const base = config ?? DEFAULT_WEBSEARCH_FALLBACK_CONFIG;

  const [enabled, setEnabled] = useState(base.enabled);
  const [provider, setProvider] = useState<WebSearchFallbackProvider>(base.provider);
  const [endpoint, setEndpoint] = useState(base.endpoint ?? "");
  const [apiKey, setApiKey] = useState(base.apiKey ?? "");
  const [crawlResults, setCrawlResults] = useState(base.crawlResults);
  const [maxResults, setMaxResults] = useState(base.maxResults);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(base.enabled);
    setProvider(base.provider);
    setEndpoint(base.endpoint ?? "");
    setApiKey(base.apiKey ?? "");
    setCrawlResults(base.crawlResults);
    setMaxResults(base.maxResults);
  }, [base.apiKey, base.crawlResults, base.enabled, base.endpoint, base.maxResults, base.provider]);

  const draft: WebSearchFallbackConfig = {
    enabled: enabled && provider !== "none",
    provider,
    endpoint: endpoint.trim() || undefined,
    apiKey: apiKey.trim() || undefined,
    crawlResults: Math.min(5, Math.max(0, Number.isFinite(crawlResults) ? crawlResults : 0)),
    maxResults: Math.min(20, Math.max(1, Number.isFinite(maxResults) ? maxResults : 8)),
  };

  const activeReady = isWebSearchFallbackUsable(draft);
  const invalidWhenEnabled = draft.enabled && !activeReady;

  const handleSave = useCallback(async () => {
    if (invalidWhenEnabled) {
      toast(intl.formatMessage({ id: "settings.webSearchFallback.invalidConfig" }));
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
      toast(intl.formatMessage({ id: "settings.webSearchFallback.saved" }));
    } catch (error) {
      logger.warn("[WebSearchFallbackCard] 保存外置搜索兜底配置失败", {
        provider: draft.provider,
        enabled: draft.enabled,
        error: error instanceof Error ? error.message : String(error),
      });
      toast(intl.formatMessage({ id: "settings.webSearchFallback.saveFailed" }));
    } finally {
      setSaving(false);
    }
  }, [draft, intl, invalidWhenEnabled, onSave]);

  return (
    <SettingsGroupCard
      icon={<Globe />}
      title={intl.formatMessage({ id: "settings.webSearchFallback.title" })}
      badge={
        <SettingsStatusBadge tone={activeReady ? "success" : "neutral"}>
          {intl.formatMessage({
            id: activeReady
              ? "settings.webSearchFallback.badgeActive"
              : "settings.webSearchFallback.badgeOff",
          })}
        </SettingsStatusBadge>
      }
    >
      <div className="space-y-3 p-4" data-testid="websearch-fallback-card">
        <SettingsNotice tone="info" surface="inset">
          {intl.formatMessage({ id: "settings.webSearchFallback.notice" })}
        </SettingsNotice>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="websearch-fallback-enabled"
            className="text-ui-sm font-medium text-foreground"
          >
            {intl.formatMessage({ id: "settings.webSearchFallback.enableLabel" })}
          </label>
          <Switch
            id="websearch-fallback-enabled"
            checked={enabled}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              if (checked && provider === "none") {
                setProvider("search1api");
              }
            }}
            data-testid="websearch-fallback-enable-switch"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="websearch-fallback-provider"
              className="block text-ui-xs font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "settings.webSearchFallback.providerLabel" })}
            </label>
            <select
              id="websearch-fallback-provider"
              value={provider}
              onChange={(event) => {
                const nextProvider = event.target.value as WebSearchFallbackProvider;
                setProvider(nextProvider);
                if (nextProvider === "none") {
                  setEnabled(false);
                }
              }}
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-ui-sm text-foreground outline-none focus:border-primary"
              data-testid="websearch-fallback-provider-select"
            >
              {PROVIDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {intl.formatMessage({ id: option.labelId })}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="websearch-fallback-endpoint"
              className="block text-ui-xs font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "settings.webSearchFallback.endpointLabel" })}
            </label>
            <Input
              id="websearch-fallback-endpoint"
              type="url"
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder={intl.formatMessage({
                id:
                  provider === "searxng"
                    ? "settings.webSearchFallback.endpointSearxngPlaceholder"
                    : "settings.webSearchFallback.endpointOptionalPlaceholder",
              })}
              data-testid="websearch-fallback-endpoint-input"
            />
          </div>

          <div className="space-y-1 sm:col-span-2">
            <label
              htmlFor="websearch-fallback-apikey"
              className="block text-ui-xs font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "settings.webSearchFallback.apiKeyLabel" })}
            </label>
            <Input
              id="websearch-fallback-apikey"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={intl.formatMessage({
                id:
                  provider === "searxng"
                    ? "settings.webSearchFallback.apiKeyOptionalPlaceholder"
                    : "settings.webSearchFallback.apiKeyPlaceholder",
              })}
              data-testid="websearch-fallback-apikey-input"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="websearch-fallback-crawl"
              className="block text-ui-xs font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "settings.webSearchFallback.crawlResultsLabel" })}
            </label>
            <Input
              id="websearch-fallback-crawl"
              type="number"
              min={0}
              max={5}
              value={crawlResults}
              onChange={(event) => setCrawlResults(Number.parseInt(event.target.value || "0", 10))}
              data-testid="websearch-fallback-crawl-input"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="websearch-fallback-max"
              className="block text-ui-xs font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: "settings.webSearchFallback.maxResultsLabel" })}
            </label>
            <Input
              id="websearch-fallback-max"
              type="number"
              min={1}
              max={20}
              value={maxResults}
              onChange={(event) => setMaxResults(Number.parseInt(event.target.value || "8", 10))}
              data-testid="websearch-fallback-max-input"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={saving || invalidWhenEnabled}
            onClick={() => void handleSave()}
            data-testid="websearch-fallback-save"
          >
            <Save className="size-4" />
            {intl.formatMessage({ id: "settings.webSearchFallback.save" })}
          </Button>
          {invalidWhenEnabled ? (
            <span className="text-ui-xs text-destructive">
              {intl.formatMessage({ id: "settings.webSearchFallback.invalidConfig" })}
            </span>
          ) : null}
        </div>
      </div>
    </SettingsGroupCard>
  );
}

export function WebSearchFallbackCard() {
  const { settings, update } = useSettings();
  const handleSave = useCallback(
    async (next: WebSearchFallbackConfig) => {
      await update({ webSearchFallback: next });
    },
    [update],
  );
  return <WebSearchFallbackCardView config={settings?.webSearchFallback} onSave={handleSave} />;
}
