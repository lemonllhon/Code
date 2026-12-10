import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { WorkspaceSidePaneTab } from "@/features/app-shell/model/workspaceSidePane.js";
import { getSidePaneTabTitle, SidePaneTabIcon } from "./SidePaneTabTrigger.js";
import { useEffect, useRef, type DragEventHandler, type ReactNode } from "react";

export function SidePaneToolNavigation({
  tabs,
  activeTabId,
  onActivate,
  onToolDragEnd,
  children,
}: {
  children?: ReactNode;
  tabs: readonly WorkspaceSidePaneTab[];
  activeTabId: string;
  onActivate: (id: string) => void;
  onToolDragEnd?: (id: string, event: Parameters<DragEventHandler>[0]) => void;
}) {
  const { intl } = useLCodeIntl();
  const dragCancelled = useRef(false);
  const stopWatchingDrag = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stopWatchingDrag.current?.(), []);
  return (
    <nav
      className="flex min-w-0 shrink-0 items-center gap-0.5"
      aria-label={intl.formatMessage({ id: "sidePane.tools" })}
    >
      {children ??
        tabs.map((target) => {
          const selected = target.id === activeTabId;
          const text = getSidePaneTabTitle(target, intl.formatMessage);
          const id = target.type === "code-viewer" ? "files" : target.type;
          return (
            <ControlHintTooltip key={target.id} title={text} standalone>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={
                  selected
                    ? "h-7 shrink-0 rounded-sm bg-selected text-ui-sm"
                    : "h-7 shrink-0 rounded-sm text-ui-sm text-foreground-subtle"
                }
                aria-current={selected ? "page" : undefined}
                aria-label={text}
                data-testid={`side-pane-tool-${id}`}
                draggable={Boolean(onToolDragEnd)}
                onDragStart={
                  onToolDragEnd
                    ? (event) => {
                        dragCancelled.current = false;
                        const owner = event.currentTarget.ownerDocument;
                        const cancel = (event: KeyboardEvent) => {
                          if (event.key === "Escape") dragCancelled.current = true;
                        };
                        stopWatchingDrag.current?.();
                        owner.addEventListener("keydown", cancel, true);
                        stopWatchingDrag.current = () =>
                          owner.removeEventListener("keydown", cancel, true);
                        event.dataTransfer.setData("text/plain", text);
                        event.dataTransfer.effectAllowed = "move";
                      }
                    : undefined
                }
                onDragEnd={
                  onToolDragEnd
                    ? (event) => {
                        stopWatchingDrag.current?.();
                        if (!dragCancelled.current) onToolDragEnd(target.id, event);
                      }
                    : undefined
                }
                onClick={() => {
                  onActivate(target.id);
                }}
              >
                <SidePaneTabIcon tab={target} />
                <span className="max-w-36 truncate">{text}</span>
              </Button>
            </ControlHintTooltip>
          );
        })}
    </nav>
  );
}
