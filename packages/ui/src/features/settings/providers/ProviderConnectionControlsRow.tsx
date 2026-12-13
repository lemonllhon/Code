import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { ProviderProxyEditor } from "./ProviderProxyEditor.js";
import { ProviderRoutingEditor } from "./ProviderRoutingEditor.js";

/**
 * 将供应商代理与连接调度并排布局于同一行（宽容器两栏，窄屏/手机自动堆叠）。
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
  if (!services?.providerSettingsService) return null;
  const hasRouting = Boolean(services.providerSettingsService.setProviderRouting);
  if (!hasRouting) {
    return <ProviderProxyEditor providerId={providerId} channelId={channelId} />;
  }
  return (
    <div
      className="@container/connection-controls min-w-0"
      data-testid="provider-connection-controls-row"
    >
      <div className="grid min-w-0 grid-cols-1 items-start gap-3 @min-[42rem]/connection-controls:grid-cols-2">
        <ProviderProxyEditor providerId={providerId} channelId={channelId} />
        <ProviderRoutingEditor providerId={providerId} channelId={channelId} />
      </div>
    </div>
  );
}
