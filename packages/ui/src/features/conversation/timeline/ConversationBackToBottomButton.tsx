import { ArrowDownIcon } from "lucide-react";
import { TID_V4_TIMELINE_BOTTOM } from "@lcode/shared";
import { cn } from "@/shared/lib/utils.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { runUserAction } from "@/shared/lib/userActionTelemetry.js";

// v4 时间线重写滚动控件时把可访问名称误做成了可见文字，偏离旧版
// 的圆形下箭头样式；这里集中渲染图标按钮，避免两个定位分支再次产生视觉差异。
export function ConversationBackToBottomButton({
  className,
  label,
  onClick,
}: {
  className: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <TooltipButton
      aria-label={label}
      hint={label}
      type="button"
      size="icon"
      variant="outline"
      className={cn("rounded-full bg-card hover:bg-card-selected", className)}
      data-testid={TID_V4_TIMELINE_BOTTOM}
      onClick={() =>
        runUserAction({
          input: { featureId: "conversation.navigation", action: "jump_bottom", trigger: "button" },
          operation: onClick,
          completed: { resultSource: "local_commit" },
          failureStage: "timeline_scroll",
        })
      }
    >
      <ArrowDownIcon className="size-4" />
    </TooltipButton>
  );
}
