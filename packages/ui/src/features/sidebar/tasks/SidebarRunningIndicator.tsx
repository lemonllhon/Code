import { cn } from "@/shared/lib/utils.js";

/**
 * 侧边栏运行中任务的双星轻脉指示器（主星 + 伴星原地呼吸，不转圈）。
 *
 * - 使用语义活动色 `text-warning`，跨全部主题保持清晰对比，并与未读/错误/空闲裸点几何区分。
 * - 默认挂 `data-lcode-live-execution="true"`，使窗口失焦但可见（分屏旁观）时保持动态轻脉；
 *   窗口隐藏（hidden）、设置页遮挡（inert）与 prefers-reduced-motion 仍自动停帧并保留清晰双星轮廓。
 */
export function SidebarRunningIndicator({
  size = "md",
  live = true,
  className,
}: {
  size?: "sm" | "md";
  live?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-running-indicator="true"
      data-lcode-live-execution={live ? "true" : undefined}
      className={cn(
        "sidebar-running-sparkles inline-flex shrink-0 items-center justify-center text-warning",
        size === "sm" ? "size-3.5" : "size-4",
        className,
      )}
    >
      <svg viewBox="0 0 16 16" className="size-full" fill="currentColor" aria-hidden="true">
        <path
          className="sidebar-running-spark sidebar-running-spark-main"
          d="M7 2.2L8.35 6.15L12.3 7.5L8.35 8.85L7 12.8L5.65 8.85L1.7 7.5L5.65 6.15Z"
        />
        <path
          className="sidebar-running-spark sidebar-running-spark-sub"
          d="M12.8 1.4L13.35 3.05L15 3.6L13.35 4.15L12.8 5.8L12.25 4.15L10.6 3.6L12.25 3.05Z"
        />
      </svg>
    </span>
  );
}
