import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command.js";
import { InputGroup, InputGroupButton, InputGroupInput } from "./input-group.js";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./popover.js";

export function TextSuggestions({
  label,
  value,
  onChange,
  groups,
  buttonLabel,
  searchLabel,
  emptyLabel,
  disabled,
  testId,
  placeholder,
  maxLength,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  groups: readonly {
    label?: string;
    options: readonly { value: string; label?: string; description?: string }[];
  }[];
  buttonLabel: string;
  searchLabel: string;
  emptyLabel: string;
  disabled?: boolean;
  testId?: string;
  placeholder?: string;
  maxLength?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const openedByTouch = useRef(false);
  // 触发器禁用时结束当前展开，避免重新启用后抢焦点。
  if (disabled && open) setOpen(false);

  return (
    <Popover open={open && !disabled} onOpenChange={(next) => setOpen(next && !disabled)}>
      <PopoverAnchor asChild>
        <InputGroup className="min-h-8">
          <InputGroupInput
            aria-label={label}
            autoComplete="off"
            className={className}
            data-testid={testId}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            maxLength={maxLength}
            onChange={(event) => onChange(event.target.value)}
          />
          <PopoverTrigger asChild>
            <InputGroupButton
              size="icon-sm"
              className="me-0.5 shrink-0 text-foreground-subtle"
              aria-label={buttonLabel}
              title={buttonLabel}
              disabled={disabled}
              data-testid={testId ? `${testId}-options` : undefined}
              onPointerDown={(event) => {
                openedByTouch.current = event.pointerType === "touch";
              }}
              onClick={(event) => {
                // 实体键盘和辅助技术触发的点击没有 pointerdown，也应直接聚焦搜索框。
                if (event.detail === 0) openedByTouch.current = false;
              }}
            >
              <ChevronDown className="size-3.5" />
            </InputGroupButton>
          </PopoverTrigger>
        </InputGroup>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={buttonLabel}
        className="w-(--radix-popover-trigger-width) min-w-44 gap-0 overflow-hidden rounded-lg bg-menu p-1 data-[state=closed]:pointer-events-none"
        onOpenAutoFocus={(event) => {
          if (openedByTouch.current) event.preventDefault();
        }}
      >
        <Command className="min-h-0 rounded-md bg-transparent p-0 text-foreground">
          <CommandInput
            aria-label={searchLabel}
            placeholder={searchLabel}
            className="text-mobile-input-safe md:text-ui-sm"
          />
          <CommandList className="min-h-0 overflow-y-auto overscroll-contain">
            <CommandEmpty className="px-2 py-3 text-ui-sm text-foreground-subtle">
              {emptyLabel}
            </CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group.label ?? ""} heading={group.label} className="p-0">
                {group.options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.value}
                    keywords={[option.label ?? "", option.description ?? ""]}
                    data-checked={option.value === value}
                    disabled={disabled}
                    className="rounded-md text-ui-sm"
                    onSelect={() => {
                      if (disabled || !open) return;
                      onChange(option.value);
                      setOpen(false);
                    }}
                  >
                    <span className="min-w-0 break-all">
                      {option.label ?? option.value}
                      {option.description ? (
                        <span className="block text-ui-xs text-foreground-subtle">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
