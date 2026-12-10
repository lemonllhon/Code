import { useEffect, useMemo, useState } from "react";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDate(value: string): Date | null {
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

function formatIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isOutOfRange(iso: string, min?: string, max?: string): boolean {
  if (min && iso < min) return true;
  if (max && iso > max) return true;
  return false;
}

export interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  placeholder?: string;
  locale?: string;
  todayLabel?: string;
  clearLabel?: string;
  openCalendarLabel?: string;
  previousMonthLabel?: string;
  nextMonthLabel?: string;
  "aria-label"?: string;
  className?: string;
  id?: string;
  "data-testid"?: string;
}

/**
 * 主题化日期选择器：取代浏览器原生 <input type="date"> 弹层，
 * 保留受控 YYYY-MM-DD 值、手输校验及 min/max 互斥边界。
 */
export function DatePicker({
  value,
  onChange,
  min,
  max,
  disabled = false,
  placeholder = "YYYY-MM-DD",
  locale = "en-US",
  todayLabel,
  clearLabel,
  openCalendarLabel,
  previousMonthLabel,
  nextMonthLabel,
  "aria-label": ariaLabel,
  className,
  id,
  "data-testid": testId,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const parsedValue = useMemo(() => parseIsoDate(value), [value]);
  const [viewMonth, setViewMonth] = useState<Date>(() => {
    const base = parseIsoDate(value) ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });

  useEffect(() => {
    setDraft(value);
    const parsed = parseIsoDate(value);
    if (parsed) {
      setViewMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
    }
  }, [value]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const isZh = locale.toLowerCase().startsWith("zh");
  const resolvedTodayLabel = todayLabel ?? (isZh ? "今天" : "Today");
  const resolvedClearLabel = clearLabel ?? (isZh ? "清空" : "Clear");
  // 日历触发按钮使用独立无障碍名称，避免与输入框同名导致 getByLabel 严格匹配冲突。
  const resolvedOpenCalendarLabel = openCalendarLabel ?? (isZh ? "选择日期" : "Choose date");
  const calendarButtonLabel = ariaLabel
    ? `${ariaLabel} · ${resolvedOpenCalendarLabel}`
    : resolvedOpenCalendarLabel;
  const resolvedPrevLabel = previousMonthLabel ?? (isZh ? "上个月" : "Previous month");
  const resolvedNextLabel = nextMonthLabel ?? (isZh ? "下个月" : "Next month");

  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
    // 2024-01-07 为周日，按周日到周六生成短标题
    return Array.from({ length: 7 }, (_, offset) =>
      formatter.format(new Date(2024, 0, 7 + offset)),
    );
  }, [locale]);

  const monthHeading = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "long",
      }).format(viewMonth),
    [locale, viewMonth],
  );

  const calendarDays = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDayOfWeek = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];
    const prevMonthLastDate = new Date(year, month, 0).getDate();
    for (let i = firstDayOfWeek - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthLastDate - i);
      cells.push({ iso: formatIsoDate(d), day: d.getDate(), inMonth: false });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(year, month, day);
      cells.push({ iso: formatIsoDate(d), day, inMonth: true });
    }
    while (cells.length < 42) {
      const nextDay = cells.length - firstDayOfWeek - daysInMonth + 1;
      const d = new Date(year, month + 1, nextDay);
      cells.push({ iso: formatIsoDate(d), day: d.getDate(), inMonth: false });
    }
    return cells;
  }, [viewMonth]);

  const todayIso = formatIsoDate(new Date());
  const todayDisabled = isOutOfRange(todayIso, min, max);

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (value !== "") onChange("");
      return;
    }
    const parsed = parseIsoDate(trimmed);
    if (!parsed) {
      setDraft(value);
      return;
    }
    const iso = formatIsoDate(parsed);
    if (isOutOfRange(iso, min, max)) {
      setDraft(value);
      return;
    }
    if (iso !== value) onChange(iso);
  };

  const selectDate = (iso: string) => {
    if (disabled || isOutOfRange(iso, min, max)) return;
    setDraft(iso);
    onChange(iso);
    setOpen(false);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  };

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (!disabled) setOpen(next);
      }}
    >
      <div
        className={cn("relative flex min-w-0 items-center", className)}
        data-slot="date-picker"
        data-testid={testId}
      >
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          min={min}
          max={max}
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={draft}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            const trimmed = next.trim();
            if (trimmed === "") {
              if (value !== "") onChange("");
              return;
            }
            const parsed = parseIsoDate(trimmed);
            if (parsed) {
              const iso = formatIsoDate(parsed);
              if (!isOutOfRange(iso, min, max)) {
                onChange(iso);
              }
            }
          }}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft();
              setOpen(false);
            } else if (event.key === "Escape") {
              setDraft(value);
              setOpen(false);
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-sm pr-11 font-mono text-mobile-input-safe tabular-nums md:text-ui-sm"
        />
        <div className="absolute right-0.5 flex items-center gap-0.5">
          {value && !disabled ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={resolvedClearLabel}
              onClick={() => {
                setDraft("");
                onChange("");
              }}
              className="text-foreground-subtle hover:text-foreground"
            >
              <XIcon className="size-3" aria-hidden="true" />
            </Button>
          ) : null}
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={calendarButtonLabel}
              aria-expanded={open}
              className="text-foreground-subtle hover:text-foreground"
            >
              <CalendarIcon className="size-3.5" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </div>
      </div>
      <PopoverContent
        align="start"
        className="w-64 gap-2 rounded-xl border border-popover-border bg-popover p-2.5 text-popover-foreground shadow-md"
      >
        <div className="flex items-center justify-between gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={resolvedPrevLabel}
            onClick={() => shiftMonth(-1)}
          >
            <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
          </Button>
          <span className="text-ui-sm font-medium text-foreground">{monthHeading}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={resolvedNextLabel}
            onClick={() => shiftMonth(1)}
          >
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center" role="row">
          {weekdayLabels.map((label, idx) => (
            <span
              key={idx}
              className="py-1 text-ui-xs font-medium text-foreground-subtlest"
              aria-hidden="true"
            >
              {label}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-0.5" role="grid" aria-label={monthHeading}>
          {calendarDays.map((cell) => {
            const selected = parsedValue !== null && cell.iso === value;
            const isToday = cell.iso === todayIso;
            const cellDisabled = isOutOfRange(cell.iso, min, max);
            return (
              <button
                key={cell.iso}
                type="button"
                disabled={cellDisabled}
                aria-label={cell.iso}
                aria-pressed={selected}
                onClick={() => selectDate(cell.iso)}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md text-ui-sm tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:pointer-events-none disabled:opacity-35",
                  selected
                    ? "bg-primary font-medium text-primary-foreground"
                    : isToday
                      ? "border border-border-hover bg-surface font-medium text-foreground hover:bg-hover"
                      : cell.inMonth
                        ? "text-foreground hover:bg-hover"
                        : "text-foreground-subtlest hover:bg-hover",
                )}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between border-t border-border pt-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={todayDisabled}
            onClick={() => selectDate(todayIso)}
          >
            {resolvedTodayLabel}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!value}
            onClick={() => {
              setDraft("");
              onChange("");
              setOpen(false);
            }}
          >
            {resolvedClearLabel}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
