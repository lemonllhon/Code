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
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  GripVerticalIcon,
} from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import {
  draftExecutionLocationSchema,
  type DraftExecutionLocation,
  type ProjectSessionExecutionPreference,
} from "@lcode/shared";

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
  const order = project?.kind === "priority" ? project.order : globalPriority;
  const summary = project?.kind === "fixed" ? [project.mode] : order;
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
          title={summary.map(label).join(" → ")}
          aria-label={`${text("worktree.defaultMode")}: ${summary.map(label).join(" → ")}`}
          data-testid={project ? "configuration-execution" : "global-execution-mode"}
        >
          <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-ui-sm">
            {summary.map((mode, index) => (
              <span className="inline-flex shrink-0 items-center gap-1" key={mode}>
                {index > 0 ? (
                  <ArrowRightIcon className="size-3.5 text-foreground-subtle" aria-hidden="true" />
                ) : null}
                {label(mode)}
              </span>
            ))}
          </span>
          <ChevronDownIcon className="size-3.5 text-foreground-subtle" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="gap-2 bg-menu p-2"
        align="end"
        collisionPadding={12}
        data-testid="execution-preference-popover"
      >
        {project ? (
          <Select
            value={project.kind}
            disabled={disabled}
            onValueChange={(kind) => {
              if (kind === "inherit") onProjectPreference?.({ kind });
              if (kind === "priority") onProjectPreference?.({ kind, order: [...order] });
              if (kind === "fixed") onProjectPreference?.({ kind, mode: summary[0] ?? "local" });
            }}
          >
            <SelectTrigger
              aria-label={text("worktree.priority.policy")}
              data-testid="execution-preference-kind"
              className="w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">{text("worktree.mode.inherit")}</SelectItem>
              <SelectItem value="priority">{text("worktree.priority.custom")}</SelectItem>
              <SelectItem value="fixed">{text("worktree.priority.fixed")}</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
        {project?.kind === "fixed" ? (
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
            <SelectTrigger
              aria-label={text("worktree.priority.fixed")}
              data-testid="execution-fixed-mode"
              className="w-full"
            >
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
                      disabled={disabled || project?.kind === "inherit"}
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
