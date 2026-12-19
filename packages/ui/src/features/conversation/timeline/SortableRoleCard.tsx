import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ModelSelectionView } from "@lcode/services";
import type { AgentSummary, resolvePlanRoleRule } from "@lcode/shared";
import { modelSpeedLabelId } from "@/features/composer/toolbar/modelSpeedOptions.js";
import { thoughtLevelLabelId } from "@/features/composer/toolbar/thoughtLevelLabels.js";
import { formatFriendlyProviderModelDisplay } from "@/features/settings/providers/model/registryProviderView.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  isReadOnlyRoleAgent,
  normalizeRoleKey,
  resolveRoleColorDotClass,
  resolveRoleDisplayDescription,
  resolveRoleDisplayLabel,
} from "./roleTeamPanelModel.js";

export interface SortableRoleCardProps {
  agent: AgentSummary & { expectedRule?: ReturnType<typeof resolvePlanRoleRule> };
  activeCount: number;
  locale: string;
  modelSelectionView?: ModelSelectionView | null;
  canMention: boolean;
  /** 存在活跃置顶角色或只读不可交互时暂停拖拽，防止临时置顶位污染持久化摆放顺序。 */
  dragDisabled: boolean;
  suppressClickRef: { current: boolean };
  onMentionRole?: (roleName: string) => void;
}

/** 角色协作台内的可拖拽角色卡片：点击或键盘 Enter/Space 插入 @角色，桌面鼠标拖动 >=6px 调整顺序。 */
export function SortableRoleCard({
  agent,
  activeCount,
  locale,
  modelSelectionView = null,
  canMention,
  dragDisabled,
  suppressClickRef,
  onMentionRole,
}: SortableRoleCardProps) {
  const { intl } = useLCodeIntl();
  const roleKey = normalizeRoleKey(agent.name);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: roleKey,
    disabled: dragDisabled,
  });
  const label = resolveRoleDisplayLabel(agent.name, locale);
  const description = resolveRoleDisplayDescription(agent, locale);
  const readOnly = isReadOnlyRoleAgent(agent);
  const isActive = activeCount > 0;
  const hint = intl.formatMessage({
    id: dragDisabled ? "chat.statusPanel.roleDragPausedHint" : "chat.statusPanel.roleDragHint",
  });
  const formatReasoning = (level: string | undefined) => {
    if (!level) return undefined;
    const labelId = thoughtLevelLabelId(level.trim().toLowerCase());
    return labelId ? intl.formatMessage({ id: labelId }) : level;
  };
  const formatSpeed = (speed: string | undefined) => {
    if (!speed) return undefined;
    const labelId = modelSpeedLabelId(speed);
    return labelId ? intl.formatMessage({ id: labelId }) : speed;
  };
  const rule = agent.expectedRule;
  const expected =
    rule?.mode === "parent"
      ? [intl.formatMessage({ id: "settings.plans.parent" }), formatReasoning(rule.reasoningLevel)]
          .filter(Boolean)
          .join(" · ")
      : rule
        ? [
            formatFriendlyProviderModelDisplay(rule.selection, modelSelectionView),
            formatReasoning(rule.selection.options?.reasoningLevel),
            formatSpeed(rule.selection.options?.speed),
          ]
            .filter(Boolean)
            .join(" · ")
        : "";
  const modelHint = expected
    ? intl.formatMessage({ id: "settings.plans.expected" }, { model: expected })
    : "";
  const tooltipText = description
    ? intl.formatMessage(
        { id: "chat.statusPanel.roleTooltipWithDescription" },
        { name: agent.name, description, hint },
      )
    : intl.formatMessage({ id: "chat.statusPanel.roleTooltip" }, { name: agent.name, hint });

  // dnd-kit 变换可能携带 scale；钳回 1 避免双列网格卡片拖拽瞬间被拉伸变形。
  const style = transform
    ? {
        transform: CSS.Transform.toString({ ...transform, scaleX: 1, scaleY: 1 }),
        transition,
      }
    : { transition };

  // 根因：直接展开 {...attributes} 会覆写原生 <button> 的 role 与 tabIndex（甚至让 disabled 按钮可聚焦）。
  // 修复依据：仅在允许拖拽时绑定鼠标监听，并剥离 role/tabIndex 保留原生按钮键盘激活（Enter/Space 点名）语义。
  const { role: _role, tabIndex: _tabIndex, ...safeDragAttributes } = attributes;
  const dragProps = dragDisabled ? {} : { ...safeDragAttributes, ...listeners };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("min-w-0", isDragging && "relative z-10 opacity-90")}
    >
      <ControlHintTooltip title={[tooltipText, modelHint].filter(Boolean).join(" · ")} side="left">
        <button
          type="button"
          disabled={!canMention}
          data-testid={`status-panel-role-${agent.name}`}
          data-role-active={String(isActive)}
          aria-description={modelHint || undefined}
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
              : "border-border/80 bg-surface/40 dark:bg-surface/85",
            isDragging && "cursor-grabbing border-border-hover shadow-md ring-1 ring-border-hover",
            !isDragging &&
              (canMention
                ? dragDisabled
                  ? "cursor-pointer hover:border-border-hover hover:bg-hover/85"
                  : "cursor-grab hover:border-border-hover hover:bg-hover/85 active:cursor-grabbing"
                : "cursor-default opacity-70"),
          )}
          {...dragProps}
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
