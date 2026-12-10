import { useState } from "react";
import { Check, CircleAlert, Copy, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

export function SidebarRemoteError({
  error,
  onReconnect,
}: {
  error: string;
  onReconnect: () => void;
}) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const title = intl.formatMessage({ id: "workspaceSidebar.notConnected" });
  const copyLabel = intl.formatMessage({
    id: copied ? "chat.toolCall.copyError.copied" : "chat.toolCall.copyError",
  });
  async function copyError() {
    try {
      await navigator.clipboard.writeText(error);
      setCopied(true);
    } catch {
      logger.warn("[SidebarRemoteError] 无法复制远程连接详情");
    }
  }
  return (
    // 悬停只显示简短状态。复制和重连在点击后打开的浮层里，触屏也能访问。
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setHintOpen(false);
        if (!next) setCopied(false);
      }}
    >
      <ControlHintTooltip
        title={title}
        open={!open && hintOpen}
        onOpenChange={setHintOpen}
        className="pointer-events-none data-closed:hidden"
        standalone
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-6 shrink-0 text-warning hover:text-warning"
            aria-label={title}
            data-testid="sidebar-remote-error"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <CircleAlert aria-hidden className="size-3.5" />
          </Button>
        </PopoverTrigger>
      </ControlHintTooltip>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label={title}
        data-testid="sidebar-remote-error-details"
        className="gap-2.5 p-3"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="text-ui-sm font-medium">{title}</div>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md bg-surface p-2 font-mono text-ui-sm select-text">
          {error}
        </pre>
        <div className="flex flex-wrap justify-end gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => void copyError()}>
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copyLabel}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onReconnect}>
            <RefreshCw aria-hidden />
            {intl.formatMessage({ id: "workspaceSidebar.reconnect" })}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
