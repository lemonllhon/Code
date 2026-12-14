import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { AgentSummary } from "@lcode/shared";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  isReadOnlyRoleAgent,
  normalizeRoleKey,
  resolveRoleColorDotClass,
  resolveRoleDisplayLabel,
} from "./roleTeamPanelModel.js";

export interface SortableRoleCardProps {
  agent: AgentSummary;
  activeCount: number;
  locale: string;
  canMention: boolean;
  suppressClickRef: { current: boolean };
  onMentionRole?: (roleName: string) => void;
}

/** 角色协作台内的可拖拽角色卡片：点击向输入框插入 @角色，鼠标拖动 >=6px 调整摆放顺序。 */
export function SortableRoleCard({
  agent,
  activeCount,
  locale,
  canMention,
  suppressClickRef,
  onMentionRole,
}: SortableRoleCardProps) {
  const { intl } = useLCodeIntl();
  const roleKey = normalizeRoleKey(agent.name);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: roleKey,
  });
  const label = resolveRoleDisplayLabel(agent.name, locale);
  const readOnly = isReadOnlyRoleAgent(agent);
  const isActive = activeCount > 0;
  const dragHint = intl.formatMessage({ id: "chat.statusPanel.roleDragHint" });
  const tooltipText = agent.description
    ? `@${agent.name} · ${agent.description}（${dragHint}）`
    : `@${agent.name} · ${dragHint}`;

  // dnd-kit 变换可能携带 scale；钳回 1 避免双列网格卡片拖拽瞬间被拉伸变形。
  const style = transform
    ? {
        transform: CSS.Transform.toString({ ...transform, scaleX: 1, scaleY: 1 }),
        transition,
      }
    : { transition };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("min-w-0", isDragging && "relative z-10 opacity-90")}
    >
      <ControlHintTooltip title={tooltipText} side="left">
        <button
          type="button"
          disabled={!canMention}
          data-testid={`status-panel-role-${agent.name}`}
          data-role-active={String(isActive)}
          aria-label={intl.formatMessage(
            { id: "chat.statusPanel.mentionRoleAria" },
            { name: agent.name },
          )}
          onClick={() => {
            if (suppressClickRef.current) {
              return;
            }
            onMentionRole?.(agent.name);
          }}
          className={cn(
            "flex h-7.5 w-full min-w-0 select-none items-center gap-1.5 rounded-lg border px-2 text-left text-ui-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
            isActive
              ? "border-success/60 bg-selected/85 shadow-2xs"
              : "border-border/70 bg-surface/65",
            isDragging && "cursor-grabbing border-border shadow-md ring-1 ring-border",
            !isDragging &&
              (canMention
                ? "cursor-grab hover:border-border hover:bg-hover active:cursor-grabbing"
                : "cursor-default opacity-70"),
          )}
          {...attributes}
          {...listeners}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              isActive
                ? "animate-pulse bg-success"
                : resolveRoleColorDotClass(agent.name, agent.color),
            )}
          />
          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
          {isActive ? (
            <span
              data-testid={`status-panel-role-active-${agent.name}`}
              className="shrink-0 text-ui-xs font-medium tabular-nums text-success"
            >
              {activeCount > 1
                ? `×${activeCount}`
                : intl.formatMessage({ id: "chat.statusPanel.roleActive" })}
            </span>
          ) : readOnly ? (
            <span className="shrink-0 text-ui-xs text-foreground-subtlest">
              {intl.formatMessage({ id: "chat.statusPanel.roleReadOnly" })}
            </span>
          ) : null}
        </button>
      </ControlHintTooltip>
    </div>
  );
}
