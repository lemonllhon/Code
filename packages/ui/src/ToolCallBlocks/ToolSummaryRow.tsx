import {
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { ChevronRightIcon } from "lucide-react";
import { testId, TID_TOOL_SUMMARY_TRIGGER } from "@lcode/shared";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { QueuedSummaryContent } from "@/ToolCallBlocks/QueuedSummaryContent.js";

export interface ToolSummaryAction {
  ariaLabel: string;
  onActivate: () => void;
  testId?: string;
}

function handleToolSummaryActionKeyDown(
  event: Pick<KeyboardEvent<HTMLDivElement>, "key" | "preventDefault">,
  onActivate: () => void,
): boolean {
  if (event.key !== "Enter" && event.key !== " ") {
    return false;
  }

  event.preventDefault();
  onActivate();
  return true;
}

const SUMMARY_CONTROL_SELECTOR =
  "a,button,input,select,textarea,[contenteditable=true],[role=button],[data-slot=tooltip-trigger]";

function shouldActivateSummary(event: MouseEvent<HTMLDivElement>) {
  const { currentTarget, target } = event;
  const document = currentTarget.ownerDocument;
  const ElementClass = document.defaultView?.Element;
  if (
    event.defaultPrevented ||
    !ElementClass ||
    !(target instanceof ElementClass) ||
    !currentTarget.contains(target)
  ) {
    return false;
  }

  const control = target.closest(SUMMARY_CONTROL_SELECTOR);
  if (control !== currentTarget && currentTarget.contains(control)) {
    return false;
  }

  // 拖选文本结束时也可能产生 click。保留本行选区，让用户能直接复制。
  const selection = document.getSelection();
  return !selection || selection.isCollapsed || !selection.containsNode(currentTarget, true);
}

interface ToolSummaryRowProps {
  action?: ToolSummaryAction;
  animateContent: boolean;
  canToggle: boolean;
  contentKey: string;
  contentRefreshVersion?: string;
  diffCount?: ReactNode;
  disableContentAnimation: boolean;
  forceOpen: boolean;
  icon: ReactNode;
  isExpanded: boolean;
  kindDetail?: ReactNode;
  kindLabel: ReactNode;
  kindLabelClassName: string;
  primaryText: ReactNode;
  prioritizePrimaryText?: boolean;
  secondaryText?: ReactNode;
  separator?: ReactNode;
  showIcon: boolean;
  sourceLabel?: ReactNode;
  statusNode?: ReactNode;
  title?: string;
  toggleAriaLabel: string;
  toolId: string;
}

function SummaryLeadingContent({
  icon,
  kindDetail,
  kindLabel,
  kindLabelClassName,
  showIcon,
  sourceLabel,
  prioritizePrimaryText,
}: Pick<
  ToolSummaryRowProps,
  | "icon"
  | "kindDetail"
  | "kindLabel"
  | "kindLabelClassName"
  | "prioritizePrimaryText"
  | "showIcon"
  | "sourceLabel"
>) {
  return (
    <>
      {showIcon ? (
        <span className="shrink-0 text-foreground-subtlest [&_svg]:text-foreground-subtlest">
          {icon}
        </span>
      ) : null}
      {kindLabel != null && kindLabel !== false && kindLabel !== "" ? (
        <span
          className={cn(
            "tool-summary-kind-label",
            kindLabelClassName,
            prioritizePrimaryText && "@max-[360px]/conversation:hidden",
          )}
        >
          {kindLabel}
        </span>
      ) : null}
      {kindDetail ? <span className="min-w-0 shrink-0">{kindDetail}</span> : null}
      {sourceLabel ? (
        <span
          className={cn(
            "shrink-0 rounded border border-border bg-background-alt px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest",
            prioritizePrimaryText && "@max-[360px]/conversation:hidden",
          )}
        >
          {sourceLabel}
        </span>
      ) : null}
    </>
  );
}

function SummaryContent({
  animateContent,
  contentKey,
  contentRefreshVersion,
  diffCount,
  disableContentAnimation,
  isExpanded,
  primaryText,
  prioritizePrimaryText,
  secondaryText,
  separator,
  statusNode,
}: Pick<
  ToolSummaryRowProps,
  | "animateContent"
  | "contentKey"
  | "contentRefreshVersion"
  | "diffCount"
  | "disableContentAnimation"
  | "isExpanded"
  | "primaryText"
  | "prioritizePrimaryText"
  | "secondaryText"
  | "separator"
  | "statusNode"
>) {
  const hasSummaryContent = [primaryText, secondaryText, diffCount, statusNode].some(
    (node) => node != null && node !== false && node !== "",
  );

  // 展开态可能主动清空摘要，但渲染空 flex 容器的话，标题行的 gap
  // 会在“类别—空容器—箭头”之间计算两次，视觉上形成一块异常大的空白。
  if (!hasSummaryContent) {
    return null;
  }

  return (
    <div
      className={cn(
        "tool-summary-content min-w-0 flex max-w-full items-center gap-2 text-foreground-subtlest",
        prioritizePrimaryText && "flex-1 overflow-hidden",
      )}
    >
      {separator != null ? (
        <span className="shrink-0 text-foreground-subtlest">{separator}</span>
      ) : null}
      <QueuedSummaryContent
        contentKey={contentKey}
        contentRefreshVersion={contentRefreshVersion}
        primaryText={primaryText}
        secondaryText={secondaryText}
        trailingText={diffCount}
        enabled={animateContent && !isExpanded}
        disableAnimation={disableContentAnimation}
      />
      {statusNode}
    </div>
  );
}

export function ToolSummaryRow(props: ToolSummaryRowProps) {
  const { action, canToggle, forceOpen, isExpanded, title, toggleAriaLabel, toolId } = props;
  const expandButton = useRef<HTMLButtonElement>(null);
  // 标题使用共享提示，避免系统气泡遮挡同一行的展开与文件入口。
  const summaryWithHint = (row: ReactElement) =>
    title ? <ControlHintTooltip title={title}>{row}</ControlHintTooltip> : row;
  const sharedContent = (
    <>
      <SummaryLeadingContent {...props} />
      <SummaryContent {...props} />
    </>
  );

  if (action) {
    return summaryWithHint(
      <div
        data-testid={action.testId ?? testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
        role="button"
        tabIndex={0}
        aria-label={action.ariaLabel}
        onClick={(event) => {
          if (shouldActivateSummary(event)) action.onActivate();
        }}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget) {
            handleToolSummaryActionKeyDown(event, action.onActivate);
          }
        }}
        className="group/tool-summary inline-flex max-w-full min-w-0 cursor-pointer items-center gap-2 self-start text-left text-ui-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      >
        {sharedContent}
      </div>,
    );
  }

  if (canToggle) {
    return summaryWithHint(
      <div
        className={cn(
          "inline-flex max-w-full min-w-0 items-center gap-1 self-start rounded-lg text-start text-ui-base select-text",
          !forceOpen && "cursor-pointer hover:bg-hover",
        )}
        onClick={(event) => {
          if (shouldActivateSummary(event)) expandButton.current?.click();
        }}
      >
        <div className="inline-flex max-w-full min-w-0 items-center gap-2">{sharedContent}</div>
        <CollapsibleTrigger asChild>
          <Button
            ref={expandButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            data-testid={testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
            aria-label={toggleAriaLabel}
            disabled={forceOpen}
            className="rounded-lg text-foreground-subtle hover:bg-transparent aria-expanded:bg-transparent aria-expanded:text-foreground disabled:opacity-70"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform rtl:-scale-x-100 motion-reduce:transition-none",
                isExpanded && "rotate-90",
              )}
            />
          </Button>
        </CollapsibleTrigger>
      </div>,
    );
  }

  return summaryWithHint(
    <div
      data-testid={testId(TID_TOOL_SUMMARY_TRIGGER, toolId)}
      className="group/tool-summary cursor-default flex min-h-6 w-full min-w-0 items-center gap-2 text-left text-ui-base transition-colors focus-visible:outline-none"
    >
      {sharedContent}
    </div>,
  );
}
