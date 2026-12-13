import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, GripVerticalIcon } from "lucide-react";
import { useId } from "react";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  draftExecutionLocationSchema,
  type DraftExecutionLocation,
  type ProjectSessionExecutionPreference,
} from "@lcode/shared";
import { Label } from "@/components/ui/label.js";

const PROJECT_RULE_MESSAGES = {
  inherit: "worktree.mode.inherit",
  priority: "worktree.priority.custom",
  fixed: "worktree.priority.fixed",
} as const;

function PriorityRow({
  mode,
  label,
  moveLabel,
  index,
  length,
  disabled,
  onMove,
}: {
  mode: DraftExecutionLocation;
  label: string;
  moveLabel: (direction: "drag" | "up" | "down") => string;
  index: number;
  length: number;
  disabled: boolean;
  onMove: (from: number, to: number) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: mode, disabled });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "flex min-h-8 items-center gap-1 rounded-md px-1",
        isDragging && "relative z-10 bg-selected shadow-md",
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        className="touch-none cursor-grab active:cursor-grabbing"
        {...attributes}
        {...listeners}
        aria-label={moveLabel("drag")}
        data-testid={`execution-priority-drag-${mode}`}
      >
        <GripVerticalIcon />
      </Button>
      <span className="min-w-0 flex-1 text-ui-sm">{label}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={disabled || index === 0}
        onClick={() => onMove(index, index - 1)}
        aria-label={moveLabel("up")}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={disabled || index === length - 1}
        onClick={() => onMove(index, index + 1)}
        aria-label={moveLabel("down")}
      >
        <ArrowDownIcon />
      </Button>
    </li>
  );
}

export function ExecutionPriorityControl({
  globalPriority,
  project,
  disabled,
  onPriority,
  onProjectPreference,
}: {
  globalPriority: DraftExecutionLocation[];
  project?: ProjectSessionExecutionPreference;
  disabled: boolean;
  onPriority?: (order: DraftExecutionLocation[]) => void;
  onProjectPreference?: (preference: ProjectSessionExecutionPreference) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const label = (mode: DraftExecutionLocation) => text(`worktree.mode.${mode}`);
  const locationId = useId();
  const order = project?.kind === "priority" ? project.order : globalPriority;
  const summary = project?.kind === "fixed" ? [project.mode] : order;
  const summaryText = summary.map(label).join(" → ");
  const ruleLabel = project && text(PROJECT_RULE_MESSAGES[project.kind]);
  const triggerSummary = ruleLabel ? `${ruleLabel} · ${summaryText}` : summaryText;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const move = (from: number, to: number) => {
    if (disabled || from < 0 || to < 0 || from === to || to >= order.length) return;
    const next = arrayMove(order, from, to);
    if (project) onProjectPreference?.({ kind: "priority", order: next });
    else onPriority?.(next);
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full min-w-0 justify-between gap-1.5"
          disabled={disabled}
          title={triggerSummary}
          aria-label={`${text("worktree.defaultMode")} · ${triggerSummary}`}
          data-testid={project ? "configuration-execution" : "global-execution-mode"}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {ruleLabel ? (
              <span className="shrink-0 whitespace-nowrap rounded-md bg-selected px-1.5 py-0.5 text-ui-xs font-medium">
                {ruleLabel}
              </span>
            ) : null}
            <span className="truncate text-ui-sm">{summaryText}</span>
          </span>
          <ChevronDownIcon className="size-3.5 text-foreground-subtle" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="gap-2 bg-popover p-2"
        align="end"
        collisionPadding={12}
        data-testid="execution-preference-popover"
      >
        {project ? (
          <div className="flex flex-col gap-1 border-b border-border pb-2">
            <p className="px-1 text-ui-sm font-medium">{text("worktree.priority.policy")}</p>
            <div
              role="group"
              aria-label={text("worktree.priority.policy")}
              className="grid grid-cols-3 gap-0.5 rounded-lg bg-surface p-0.5"
            >
              {(["inherit", "priority", "fixed"] as const).map((kind) => (
                <Button
                  key={kind}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={project.kind === kind}
                  disabled={disabled}
                  className="min-h-8 min-w-0 whitespace-normal break-words px-1.5 text-ui-sm aria-pressed:bg-selected aria-pressed:font-medium aria-pressed:hover:bg-selected"
                  onClick={() => {
                    if (project.kind === kind) return;
                    if (kind === "inherit") onProjectPreference?.({ kind });
                    if (kind === "priority") onProjectPreference?.({ kind, order: [...order] });
                    if (kind === "fixed")
                      onProjectPreference?.({ kind, mode: summary[0] ?? "local" });
                  }}
                >
                  <span className="min-w-0">{text(PROJECT_RULE_MESSAGES[kind])}</span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {/* 继承只展示全局结果，项目规则决定浮层里可编辑的内容。 */}
        {project?.kind === "inherit" ? (
          <div className="flex flex-col gap-1 px-1">
            <p className="text-ui-sm font-medium">{text("worktree.priority.globalOrder")}</p>
            <p className="text-ui-sm text-foreground-subtle">{summaryText}</p>
          </div>
        ) : project?.kind === "fixed" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor={locationId} className="px-1 text-ui-sm font-medium">
              {text("worktree.priority.location")}
            </Label>
            <Select
              value={project.mode}
              disabled={disabled}
              onValueChange={(mode) =>
                onProjectPreference?.({
                  kind: "fixed",
                  mode: draftExecutionLocationSchema.parse(mode),
                })
              }
            >
              <SelectTrigger id={locationId} data-testid="execution-fixed-mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {draftExecutionLocationSchema.options.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {label(mode)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <>
            <p className="px-1 text-ui-sm text-foreground-subtle">
              {text("worktree.priority.hint")}
            </p>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (over)
                  move(
                    order.findIndex((mode) => mode === active.id),
                    order.findIndex((mode) => mode === over.id),
                  );
              }}
            >
              <SortableContext items={order} strategy={verticalListSortingStrategy}>
                <ol data-testid="execution-priority-list" className="space-y-0.5">
                  {order.map((mode, index) => (
                    <PriorityRow
                      key={mode}
                      mode={mode}
                      label={label(mode)}
                      moveLabel={(direction) =>
                        intl.formatMessage(
                          { id: `worktree.priority.${direction}` },
                          { label: label(mode) },
                        )
                      }
                      index={index}
                      length={order.length}
                      disabled={disabled}
                      onMove={move}
                    />
                  ))}
                </ol>
              </SortableContext>
            </DndContext>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
