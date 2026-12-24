import { useMemo, useState } from "react";
import { Check, ChevronDown, Search, Sparkles } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { ModelBillingBadge } from "@/features/settings/providers/badges/ModelBillingBadge.js";
import { ModelInputCapabilityBadge } from "@/features/settings/providers/badges/ModelInputCapabilityBadge.js";
import { ProviderLogo } from "@/features/settings/providers/section/ProviderLogo.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type { TeamModelOption } from "./teamChatModels.js";

interface ProviderGroup {
  readonly providerId: string;
  readonly providerName: string;
  readonly providerLogo?: TeamModelOption["providerLogo"];
  readonly providerChannelId?: string;
  readonly items: TeamModelOption[];
}

export interface TeamModelSelectProps {
  value: string;
  onChange: (nextKey: string) => void;
  modelOptions: readonly TeamModelOption[];
  /** 空值选项文案（如「跟随当前默认模型」或「无」）；省略时不渲染空值项。 */
  emptyLabel?: string;
  /** 空值选项在触发器里的简短占位文本；默认沿用 emptyLabel。 */
  emptyTriggerLabel?: string;
  disabled?: boolean;
  size?: "xs" | "sm" | "default";
  align?: "start" | "center" | "end";
  ariaLabel?: string;
  testId?: string;
  className?: string;
}

export function TeamModelSelect({
  value,
  onChange,
  modelOptions,
  emptyLabel,
  emptyTriggerLabel,
  disabled = false,
  size = "sm",
  align = "start",
  ariaLabel,
  testId,
  className,
}: TeamModelSelectProps) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  // 禁用时立即收起浮层，避免恢复可用后自动弹出旧列表。
  if (disabled && open) setOpen(false);

  const selected = useMemo(
    () => (value ? modelOptions.find((opt) => opt.key === value) : undefined),
    [modelOptions, value],
  );

  const filteredGroups = useMemo<ProviderGroup[]>(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, ProviderGroup>();
    for (const opt of modelOptions) {
      if (q) {
        const hay = `${opt.providerName} ${opt.modelId} ${opt.displayName ?? ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      let group = map.get(opt.providerId);
      if (!group) {
        group = {
          providerId: opt.providerId,
          providerName: opt.providerName,
          providerLogo: opt.providerLogo,
          providerChannelId: opt.providerChannelId,
          items: [],
        };
        map.set(opt.providerId, group);
      }
      group.items.push(opt);
    }
    return [...map.values()];
  }, [modelOptions, query]);

  const showSearch = modelOptions.length > 6;
  const triggerHeight =
    size === "xs"
      ? "h-7 px-2 text-ui-xs"
      : size === "sm"
        ? "h-8 px-2.5 text-ui-xs"
        : "h-9 px-2.5 text-ui-sm";

  const handleSelect = (nextKey: string) => {
    onChange(nextKey);
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open && !disabled}
          aria-label={ariaLabel}
          disabled={disabled}
          data-testid={testId}
          data-value={value}
          className={cn(
            "group inline-flex min-w-0 max-w-full items-center justify-between gap-2 rounded-lg border border-input-border bg-input/80 text-left text-foreground transition-colors outline-none",
            "hover:border-input-border-hover hover:bg-input",
            "focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-1 focus-visible:ring-input-border-focused/30",
            "aria-expanded:border-input-border-focused aria-expanded:bg-input-focused",
            "disabled:cursor-not-allowed disabled:opacity-50",
            triggerHeight,
            className,
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {selected ? (
              <>
                <ProviderLogo
                  logo={selected.providerLogo}
                  channelId={selected.providerChannelId}
                  fallbackName={selected.providerName}
                  className="size-3.5 shrink-0"
                />
                <span className="min-w-0 truncate font-medium">
                  {selected.displayName ?? selected.modelId}
                </span>
                <span className="hidden shrink-0 text-[10px] text-foreground-subtlest sm:inline">
                  {selected.providerName}
                </span>
              </>
            ) : (
              <span className="min-w-0 truncate text-foreground-muted">
                {emptyTriggerLabel ?? emptyLabel ?? "—"}
              </span>
            )}
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-foreground-subtle transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={5}
        inert={!open || disabled}
        className="w-[min(22rem,calc(100vw-1.5rem))] gap-0 overflow-hidden rounded-xl border border-popover-border bg-menu p-0 shadow-lg"
      >
        {showSearch ? (
          <div className="flex items-center gap-2 border-b border-border/70 px-2.5 py-2">
            <Search className="size-3.5 shrink-0 text-foreground-subtlest" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setOpen(false);
                  setQuery("");
                }
              }}
              placeholder={intl.formatMessage({ id: "teamChat.builder.modelSearchPlaceholder" })}
              className="w-full min-w-0 bg-transparent text-ui-xs text-foreground placeholder:text-foreground-subtlest focus:outline-none"
            />
          </div>
        ) : null}

        <div role="listbox" className="flex max-h-72 flex-col gap-0.5 overflow-y-auto p-1.5">
          {emptyLabel && !query.trim() ? (
            <>
              <button
                type="button"
                role="option"
                aria-selected={value === ""}
                data-model-option=""
                onClick={() => handleSelect("")}
                className={cn(
                  "flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs transition-colors",
                  value === ""
                    ? "bg-selected font-medium text-foreground"
                    : "text-foreground-muted hover:bg-menu-hover hover:text-foreground",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Sparkles className="size-3.5 shrink-0 text-foreground-subtlest" />
                  <span className="truncate">{emptyLabel}</span>
                </span>
                {value === "" ? <Check className="size-3.5 shrink-0 text-foreground" /> : null}
              </button>
              {filteredGroups.length > 0 ? <div className="my-1 h-px bg-border/60" /> : null}
            </>
          ) : null}

          {filteredGroups.length === 0 ? (
            <div className="px-3 py-6 text-center text-ui-xs text-foreground-subtlest">
              {intl.formatMessage({ id: "teamChat.builder.modelSearchEmpty" })}
            </div>
          ) : (
            filteredGroups.map((group, groupIdx) => (
              <div key={group.providerId} className={cn(groupIdx > 0 && "mt-1")}>
                <div className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-md bg-menu/95 px-2 py-1 backdrop-blur-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ProviderLogo
                      logo={group.providerLogo}
                      channelId={group.providerChannelId}
                      fallbackName={group.providerName}
                      className="size-3.5 shrink-0"
                    />
                    <span className="truncate text-[11px] font-semibold tracking-wide text-foreground-muted">
                      {group.providerName}
                    </span>
                  </span>
                  <span className="shrink-0 text-[10px] tabular-nums text-foreground-subtlest">
                    {group.items.length}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-col gap-0.5">
                  {group.items.map((opt) => {
                    const active = opt.key === value;
                    const primaryName = opt.displayName ?? opt.modelId;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-model-option={opt.key}
                        onClick={() => handleSelect(opt.key)}
                        className={cn(
                          "flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs transition-colors",
                          active
                            ? "bg-selected font-medium text-foreground"
                            : "text-foreground hover:bg-menu-hover",
                        )}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="min-w-0 truncate" title={opt.label}>
                            {primaryName}
                          </span>
                          {opt.supportsVisionInput ? <ModelInputCapabilityBadge /> : null}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <ModelBillingBadge billing={opt.billing} />
                          <span className="inline-flex size-3.5 items-center justify-center">
                            {active ? <Check className="size-3.5 text-foreground" /> : null}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
