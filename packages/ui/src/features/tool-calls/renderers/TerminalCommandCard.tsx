import { CheckIcon, CopyIcon, WrapTextIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function TerminalCommandCard({
  command,
  commandLabel,
  copyLabel,
  metaLabel,
  tone = "default",
  commandTestId = "tool-command-code",
  children,
}: {
  command?: string;
  commandLabel: string;
  copyLabel?: string;
  metaLabel?: string;
  tone?: "default" | "error";
  commandTestId?: string;
  children?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const [isWrapped, setIsWrapped] = useState(true);
  const [isCopied, setIsCopied] = useState(false);
  const copyTimerRef = useRef<number>(0);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const wrapLabel = intl.formatMessage({ id: "codeBlock.wrapLines" });
  const resolvedCopyLabel = copyLabel ?? intl.formatMessage({ id: "codeBlock.copyCode" });

  const handleCopy = useCallback(async () => {
    if (!command || typeof window === "undefined" || !navigator?.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(command);
      setIsCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setIsCopied(false), 1600);
    } catch {
      // ignore clipboard denial
    }
  }, [command]);

  return (
    <div
      className={cn(
        "mb-2 overflow-hidden rounded-xl border bg-card/90",
        tone === "error" ? "border-destructive/25" : "border-border/80",
      )}
    >
      {command ? (
        <div data-testid={commandTestId} className="min-w-0">
          <div className="flex items-center justify-between gap-2 px-3.5 pt-2.5 pb-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 select-none text-ui-xs font-medium text-chat-meta">
                {commandLabel}
              </span>
              {metaLabel ? (
                <span className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtlest">
                  {metaLabel}
                </span>
              ) : null}
            </div>
            <div className="-my-0.5 -mr-1 flex shrink-0 items-center gap-0.5">
              <ControlHintTooltip title={wrapLabel} side="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={wrapLabel}
                  aria-pressed={isWrapped}
                  onClick={() => setIsWrapped((prev) => !prev)}
                  className={cn(
                    "size-6 rounded-md",
                    isWrapped
                      ? "bg-surface-hover text-foreground"
                      : "text-foreground-subtlest hover:text-foreground",
                  )}
                >
                  <WrapTextIcon className="size-3.5" />
                </Button>
              </ControlHintTooltip>
              <ControlHintTooltip title={resolvedCopyLabel} side="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={resolvedCopyLabel}
                  onClick={() => void handleCopy()}
                  className={cn(
                    "size-6 rounded-md",
                    isCopied ? "text-success" : "text-foreground-subtlest hover:text-foreground",
                  )}
                >
                  {isCopied ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                </Button>
              </ControlHintTooltip>
            </div>
          </div>
          {/* 继承 @layer base 全局 ::-webkit-scrollbar 细透明无箭头滚动条，不声明标准 thin 属性以免 Windows Chromium 回退白底箭头条。 */}
          <div className="max-h-48 overflow-auto px-3.5 pb-2.5">
            <pre
              className={cn(
                "font-mono text-ui-sm leading-[1.6] text-foreground",
                isWrapped ? "whitespace-pre-wrap break-words" : "whitespace-pre",
              )}
            >
              {command}
            </pre>
          </div>
        </div>
      ) : null}

      {children ? (
        <div
          className={cn(
            "px-3.5 py-2.5",
            command &&
              (tone === "error" ? "border-t border-destructive/20" : "border-t border-border/60"),
            tone === "error" ? "bg-destructive/[0.04]" : "bg-surface/45",
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
