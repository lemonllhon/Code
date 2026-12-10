import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group.js";
import type { IntlShape } from "./ModelTrajectoryPaneParts.js";

export function ModelTrajectorySearchBar({
  query,
  activeIndex,
  matchCount,
  onQueryChange,
  onMove,
  onClose,
  intl,
}: {
  query: string;
  activeIndex: number;
  matchCount: number;
  onQueryChange: (query: string) => void;
  onMove: (direction: "previous" | "next") => void;
  onClose: () => void;
  intl: IntlShape;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const previousLabel = intl.formatMessage({ id: "modelTrajectory.searchPrevious" });
  const nextLabel = intl.formatMessage({ id: "modelTrajectory.searchNext" });
  const closeLabel = intl.formatMessage({ id: "modelTrajectory.searchClose" });
  const disabled = matchCount === 0;

  return (
    <InputGroup
      data-trajectory-search-bar=""
      className="mt-2 min-h-8 min-w-0 gap-1 rounded-lg px-0 pr-2"
    >
      <InputGroupAddon align="inline-start" className="py-0 pl-2 pr-0 text-foreground-subtle">
        <SearchIcon className="size-3.5 shrink-0" aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "Enter") {
            event.preventDefault();
            onMove(event.shiftKey ? "previous" : "next");
          }
        }}
        placeholder={intl.formatMessage({ id: "modelTrajectory.searchPlaceholder" })}
        aria-label={intl.formatMessage({ id: "modelTrajectory.search" })}
        className="min-w-0 flex-1 px-1.5 text-ui-sm [&::-webkit-search-cancel-button]:appearance-none"
      />
      <span className="w-12 shrink-0 text-center font-mono text-ui-xs tabular-nums text-foreground-subtle">
        {matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : "0/0"}
      </span>
      <span className="flex shrink-0 items-center gap-0.5 border-l border-border pl-1.5">
        <TooltipButton
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          aria-label={previousLabel}
          hint={previousLabel}
          onClick={() => onMove("previous")}
        >
          <ArrowUpIcon className="size-3.5" />
        </TooltipButton>
        <TooltipButton
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          aria-label={nextLabel}
          hint={nextLabel}
          onClick={() => onMove("next")}
        >
          <ArrowDownIcon className="size-3.5" />
        </TooltipButton>
        <TooltipButton
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={closeLabel}
          hint={closeLabel}
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </TooltipButton>
      </span>
    </InputGroup>
  );
}
