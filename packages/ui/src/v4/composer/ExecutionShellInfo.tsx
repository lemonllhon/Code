import { Terminal } from "lucide-react";
import type { ExecutionShellState } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

/** 只展示会话投影，打开面板不会启动 Runtime 或探测用户 Shell。 */
export function ExecutionShellInfo({ shell }: { shell?: ExecutionShellState }) {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "chat.toolbar.executionShell" });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-ui-xs text-foreground-subtle"
          aria-label={label}
          data-testid="execution-shell-info"
        >
          <Terminal className="size-3.5" />
          <span className="hidden sm:inline">{shell?.name ?? label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] space-y-2 text-ui-xs">
        <p className="font-medium">{label}</p>
        {shell ? (
          <>
            <p>
              {shell.name} · {shell.dialect}
            </p>
            <code className="block break-all">
              {shell.path ?? intl.formatMessage({ id: "chat.toolbar.executionShellUnknown" })}
            </code>
            <p className="text-foreground-subtle">
              {intl.formatMessage({ id: `chat.toolbar.executionShellSource.${shell.source}` })}
            </p>
            <p className="text-foreground-subtle">
              {intl.formatMessage({ id: "chat.toolbar.executionShellBoundary" })}
            </p>
          </>
        ) : (
          <p>{intl.formatMessage({ id: "chat.toolbar.executionShellUnknown" })}</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
