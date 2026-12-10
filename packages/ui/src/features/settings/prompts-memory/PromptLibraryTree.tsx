import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Folder, Plus, Settings } from "lucide-react";
import { promptGroupKey, type PromptEntry, type PromptGroup } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export type PromptTreeGroup = PromptGroup & { prompts: PromptEntry[] };

function PromptPreview({
  prompt,
  usage,
  onClick,
}: {
  prompt: PromptEntry;
  usage?: string;
  onClick(): void;
}) {
  const title = useRef<HTMLButtonElement>(null);
  const scrollport = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const content = prompt.versions.at(-1)?.content;
  useEffect(() => {
    const trigger = title.current;
    if (!trigger) return;
    function forwardWheel(event: WheelEvent) {
      const pane = scrollport.current;
      if (!pane || event.ctrlKey || !event.deltaY) return;
      // React 的委托 wheel 默认 passive。这一行须阻止设置页滚动，并把位移交给浮层。
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pane.clientHeight : 1;
      pane.scrollTop += event.deltaY * unit;
    }
    trigger.addEventListener("wheel", forwardWheel, { passive: false });
    return () => trigger.removeEventListener("wheel", forwardWheel);
  }, []);
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={200} closeDelay={150}>
      <HoverCardTrigger asChild>
        <Button
          ref={title}
          size="sm"
          variant="ghost"
          onFocus={(event) => event.preventDefault()}
          onClick={() => {
            setOpen(false);
            onClick();
          }}
          aria-label={prompt.title}
          className="h-auto min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 py-1.5 text-start hover:bg-transparent"
        >
          <FileText aria-hidden className="size-4 shrink-0 text-foreground-subtle" />
          <span className="min-w-0">
            <span className="block truncate">{prompt.title}</span>
            {usage && (
              <span className="block truncate text-ui-xs font-normal text-foreground-subtle">
                {usage}
              </span>
            )}
          </span>
        </Button>
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="start"
        className="flex w-96 max-w-(--radix-hover-card-content-available-width) max-h-(--radix-hover-card-content-available-height) flex-col gap-2 rounded-xl border border-popover-border"
      >
        <p className="shrink-0 truncate text-ui-sm font-medium">{prompt.title}</p>
        <div
          ref={scrollport}
          data-testid="prompt-hover-body"
          className="min-h-0 max-h-72 overflow-auto overscroll-contain"
        >
          <pre className="whitespace-pre-wrap break-words text-ui-sm font-mono">{content}</pre>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

interface TreeActions {
  addPrompt(group: PromptGroup): void;
  editGroup(group: PromptTreeGroup): void;
  editPrompt(group: PromptGroup, prompt: PromptEntry): void;
  preview(prompt: PromptEntry): void;
}

function PromptGroupRow({
  group,
  actions,
  groupScopeLabel,
  promptUsage,
}: {
  group: PromptTreeGroup;
  actions: TreeActions;
  groupScopeLabel?: string;
  promptUsage(id: string): string | undefined;
}) {
  const { intl } = useLCodeIntl();
  const [expanded, setExpanded] = useState(true);
  const name =
    group.folders.join(" / ") || intl.formatMessage({ id: "settings.prompts.ungrouped" });
  const Arrow = expanded ? ChevronDown : ChevronRight;
  return (
    <li className="space-y-1 px-3 py-2" data-testid="prompt-directory-group">
      <div className="flex items-center gap-1 rounded-lg bg-surface hover:bg-hover">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          className="min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 font-medium hover:bg-transparent"
          onClick={() => setExpanded((value) => !value)}
        >
          <Arrow aria-hidden className="size-4 shrink-0 text-foreground-subtle" />
          <Folder aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{name}</span>
          {groupScopeLabel && (
            <span
              className="max-w-32 truncate text-ui-xs text-foreground-subtle"
              title={groupScopeLabel}
            >
              {groupScopeLabel}
            </span>
          )}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={() => {
            setExpanded(true);
            actions.addPrompt(group);
          }}
          aria-label={intl.formatMessage({ id: "settings.prompts.addToGroup" }, { name })}
        >
          <Plus aria-hidden className="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={() => actions.editGroup(group)}
          aria-label={intl.formatMessage({ id: "settings.prompts.editGroupNamed" }, { name })}
        >
          <Settings aria-hidden className="size-4" />
        </Button>
      </div>
      {expanded && group.prompts.length > 0 && (
        <ul className="ms-4 space-y-1 border-s border-border ps-2">
          {group.prompts.map((prompt) => (
            <li
              key={prompt.id}
              className="flex min-w-0 items-center gap-1 rounded-lg hover:bg-hover"
            >
              <PromptPreview
                prompt={prompt}
                usage={promptUsage(prompt.id)}
                onClick={() => actions.preview(prompt)}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => actions.editPrompt(group, prompt)}
                aria-label={intl.formatMessage(
                  { id: "settings.prompts.editPromptNamed" },
                  { name: prompt.title },
                )}
              >
                <Settings aria-hidden className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function PromptLibraryTree({
  groups,
  actions,
  projectLabel,
  promptUsage,
}: {
  groups: PromptTreeGroup[];
  actions: TreeActions;
  projectLabel(project: string): string;
  promptUsage(id: string): string | undefined;
}) {
  return (
    <ul className="divide-y divide-border">
      {groups.map((group) => (
        <PromptGroupRow
          key={promptGroupKey(group)}
          group={group}
          actions={actions}
          groupScopeLabel={group.project ? projectLabel(group.project) : undefined}
          promptUsage={promptUsage}
        />
      ))}
    </ul>
  );
}
