import { useState, type ReactNode } from "react";
import { Blocks } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { resolvePluginIconSource } from "@/features/settings/plugins-mcp/model/pluginIconSource.js";

/** 官方随包资源、宿主投影或 HTTPS 图标，缺失或失败时使用调用方兜底。 */
export function PluginIcon({
  src,
  pluginId,
  className,
  iconClassName,
  fallbackIcon,
}: {
  src?: string;
  pluginId?: string;
  className?: string;
  iconClassName?: string;
  fallbackIcon?: ReactNode;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const resolvedSrc = resolvePluginIconSource(pluginId, src);
  // 更新或安装可能替换之前加载失败的图标；失败只关联原来的图源。
  const showImage = Boolean(resolvedSrc) && failedSrc !== resolvedSrc;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 select-none items-center justify-center rounded-xl bg-surface",
        !showImage && "text-foreground-subtle",
        className,
      )}
    >
      {showImage ? (
        <img
          key={resolvedSrc}
          src={resolvedSrc}
          alt=""
          draggable={false}
          className="h-2/3 w-2/3 object-contain"
          onError={() => setFailedSrc(resolvedSrc)}
        />
      ) : fallbackIcon ? (
        fallbackIcon
      ) : (
        <Blocks className={cn("size-4", iconClassName)} />
      )}
    </span>
  );
}
