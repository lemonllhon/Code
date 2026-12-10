import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils.js";
import { logger } from "@/shared/lib/logger.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";

export function ExecuteOutput({
  text,
  running,
  tone = "default",
}: {
  text: string;
  running: boolean;
  tone?: "default" | "error";
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const previousTop = useRef(0);
  const hasStreamed = useRef(running);
  const [frozen, setFrozen] = useState<string | null>(null);
  const following = frozen === null;
  const display = frozen ?? text;

  useLayoutEffect(() => {
    if (running) hasStreamed.current = true;
    if (!hasStreamed.current || !following || !scroll.current) return;
    scroll.current.scrollTop = scroll.current.scrollHeight;
    // 程序吸底后记录浏览器实际位置，避免尾窗变短时把程序滚动误判为上滚。
    previousTop.current = scroll.current.scrollTop;
  }, [display, following, running]);

  return (
    <ScrollFadeViewport
      ref={scroll}
      data-testid="bash-output-scroll"
      data-following={following}
      // 继承 @layer base 透明无箭头细滚动条；不声明标准 thin 属性，避免 Windows Chromium 回退白底箭头条。
      className="min-w-0 max-w-full max-h-56 flex-none overflow-auto leading-5"
      tabIndex={0}
      onScroll={(event) => {
        const el = event.currentTarget;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
        if (hasStreamed.current && following && el.scrollTop < previousTop.current && !atBottom) {
          setFrozen(display);
          logger.debug("Bash output following changed", { following: false });
        } else if (!following && atBottom) {
          setFrozen(null);
          logger.debug("Bash output following changed", { following: true });
        }
        previousTop.current = el.scrollTop;
      }}
    >
      <pre
        data-testid={running ? "bash-output-preview-full" : "bash-result-output"}
        className={cn(
          "whitespace-pre-wrap break-words font-mono text-ui-sm leading-5",
          tone === "error" ? "text-destructive" : "text-foreground-subtle",
        )}
      >
        {display}
      </pre>
    </ScrollFadeViewport>
  );
}
