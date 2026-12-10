import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableContainer,
  DataTableHead,
  DataTableHeader,
  DataTableRow,
  DatePicker,
  NumberInput,
  RadioGroup,
  RadioGroupIndicator,
  RadioGroupItem,
  TooltipButton,
} from "@/components/controls/index.js";
import { AutomationSwitchToggle } from "@/features/settings/automations/AutomationSwitchToggle.js";
import "@lcode/ui/styles.css";

function Fixture() {
  const [date, setDate] = useState("2026-06-15");
  const [mode, setMode] = useState("fast");
  const [fontSize, setFontSize] = useState(14);
  const [enabled, setEnabled] = useState(false);

  return (
    <main className="min-h-dvh space-y-6 bg-background p-6 text-ui-base text-foreground">
      <div data-testid="fixture-ready" className="h-px w-px" />

      <section className="space-y-2">
        <DatePicker
          data-testid="demo-date-picker"
          aria-label="筛选开始日期"
          locale="zh-CN"
          value={date}
          min="2026-06-10"
          max="2026-06-20"
          onChange={setDate}
        />
        <output data-testid="demo-date-value">{date}</output>
      </section>

      <section className="space-y-2">
        <RadioGroup
          aria-label="执行模式"
          value={mode}
          onValueChange={setMode}
          className="flex gap-3"
        >
          {(["fast", "balanced", "deep"] as const).map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-1.5"
            >
              <RadioGroupItem
                value={option}
                aria-label={option}
                className="flex size-4 items-center justify-center rounded-full border border-input-border data-[state=checked]:border-primary"
              >
                <RadioGroupIndicator className="size-2 rounded-full bg-primary" />
              </RadioGroupItem>
              <span>{option}</span>
            </label>
          ))}
        </RadioGroup>
        <output data-testid="demo-radio-value">{mode}</output>
      </section>

      <section className="space-y-2">
        <NumberInput
          data-testid="demo-number-input"
          aria-label="界面字号"
          value={fontSize}
          min={12}
          max={16}
          unit="px"
          stepper
          canStepUp={fontSize < 16}
          canStepDown={fontSize > 12}
          stepUpLabel="增大字号"
          stepDownLabel="减小字号"
          onStepUp={() => setFontSize((current) => Math.min(16, current + 1))}
          onStepDown={() => setFontSize((current) => Math.max(12, current - 1))}
          onChange={(event) => {
            const parsed = Number.parseInt(event.target.value, 10);
            if (Number.isFinite(parsed)) setFontSize(parsed);
          }}
        />
        <output data-testid="demo-number-value">{fontSize}</output>
      </section>

      <section className="flex items-center gap-4">
        <AutomationSwitchToggle checked={enabled} onChange={setEnabled} ariaLabel="启用自动化" />
        <output data-testid="demo-switch-value">{String(enabled)}</output>

        <TooltipButton
          data-testid="demo-tooltip-button"
          type="button"
          variant="outline"
          hint="刷新当前视图"
        >
          刷新
        </TooltipButton>

        <TooltipButton
          data-testid="demo-disabled-tooltip-button"
          type="button"
          variant="outline"
          disabled
          hint="暂无可重试任务"
        >
          重试
        </TooltipButton>
      </section>

      <section>
        <DataTableContainer className="max-w-md">
          <DataTable>
            <DataTableHeader>
              <DataTableRow>
                <DataTableHead>名称</DataTableHead>
                <DataTableHead className="text-right">用量</DataTableHead>
              </DataTableRow>
            </DataTableHeader>
            <DataTableBody>
              <DataTableRow>
                <DataTableCell>GLM-5</DataTableCell>
                <DataTableCell className="text-right tabular-nums">12,480</DataTableCell>
              </DataTableRow>
            </DataTableBody>
          </DataTable>
        </DataTableContainer>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
