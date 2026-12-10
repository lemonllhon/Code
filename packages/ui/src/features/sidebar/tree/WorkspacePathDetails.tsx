import type { ReactElement } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useFileContextActions } from "@/features/file-explorer/hooks/useFileContextActions.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function WorkspacePathDetails({
  label,
  paths,
  trigger,
}: {
  label: string;
  paths: readonly string[];
  trigger: ReactElement;
}) {
  const { locale } = useLCodeIntl();
  const { copyPath } = useFileContextActions();
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-label={label}
        data-testid="workspace-path-details"
        className="gap-2.5 p-3"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="text-ui-sm font-medium">{label}</div>
        <ul className="max-h-44 space-y-1.5 overflow-auto rounded-md bg-surface p-2">
          {paths.map((path) => (
            <li key={path} className="font-mono text-ui-sm wrap-anywhere select-text">
              {path}
            </li>
          ))}
        </ul>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="self-end"
          onClick={() => void copyPath({ path: paths.join("\n"), kind: "directory" })}
        >
          <Copy aria-hidden />
          {locale.startsWith("zh") ? "复制路径" : "Copy paths"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
