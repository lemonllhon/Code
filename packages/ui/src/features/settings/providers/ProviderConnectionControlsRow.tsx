import { useState } from "react";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { ProviderProxyEditor } from "./ProviderProxyEditor.js";
import { ProviderRoutingEditor } from "./ProviderRoutingEditor.js";

/**
 * 将供应商代理与连接调度收口在同一卡片内：
 * 宽容器默认双栏并排（单竖分隔线 + 共享底部说明）；选自定义代理或窄屏时自动堆叠整宽展开。
 * 不使用 CSS `:has()` 祖先查询，按服务能力显式决定单/双栏布局。
 */
export function ProviderConnectionControlsRow({
  providerId,
  channelId,
}: {
  providerId?: string;
  channelId?: string;
}) {
  const services = useOptionalServices();
  const { intl } = useLCodeIntl();
  const [proxyCustomExpanded, setProxyCustomExpanded] = useState(false);
  if (!services?.providerSettingsService) return null;
  const hasRouting = Boolean(services.providerSettingsService.setProviderRouting);
  if (!hasRouting) {
    return <ProviderProxyEditor providerId={providerId} channelId={channelId} />;
  }
  return (
    <section
      className="@container/connection-controls min-w-0 space-y-2.5 rounded-xl border border-border/85 bg-surface/25 px-3.5 py-3"
      data-testid="provider-connection-controls-row"
    >
      <div
        className={cn(
          "grid min-w-0 grid-cols-1 items-center gap-3",
          !proxyCustomExpanded &&
            "@min-[44rem]/connection-controls:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @min-[44rem]/connection-controls:gap-0",
        )}
      >
        <div
          className={cn("min-w-0", !proxyCustomExpanded && "@min-[44rem]/connection-controls:pr-4")}
        >
          <ProviderProxyEditor
            providerId={providerId}
            channelId={channelId}
            embedded
            showHint={false}
            onCustomModeChange={setProxyCustomExpanded}
          />
        </div>
        <div
          className={cn(
            "min-w-0 border-t border-border/60 pt-3",
            !proxyCustomExpanded &&
              "@min-[44rem]/connection-controls:border-t-0 @min-[44rem]/connection-controls:border-l @min-[44rem]/connection-controls:pl-4 @min-[44rem]/connection-controls:pt-0",
          )}
        >
          <ProviderRoutingEditor providerId={providerId} channelId={channelId} embedded />
        </div>
      </div>
      <p data-proxy-hot-update-hint className="text-ui-xs text-foreground-subtle">
        {intl.formatMessage({ id: "settings.proxy.hotUpdateHint" })}
      </p>
    </section>
  );
}
