import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  MouseSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy } from "@dnd-kit/sortable";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import type { ModelSelectionView } from "@lcode/services";
import type { AgentSummary } from "@lcode/shared";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  getEnabledSpecialistRoles,
  getRoleActiveInstanceCount,
  mergeReorderedSubsetIntoOrder,
  normalizeRoleKey,
  sortRolesWithActiveFirst,
  useRoleTeamOrderStore,
} from "./roleTeamPanelModel.js";
import { SortableRoleCard } from "./SortableRoleCard.js";

export { getEnabledSpecialistRoles } from "./roleTeamPanelModel.js";

const DEFAULT_VISIBLE_ROLE_COUNT = 6;
const EMPTY_ACTIVE_ROLE_COUNTS: ReadonlyMap<string, number> = new Map();

export interface ConversationRoleTeamSectionProps {
  agents: readonly AgentSummary[];
  /** 当前运行中子智能体按角色名（小写）归组的活跃数量，用于在角色面板实时高亮正在使用的角色。 */
  activeRoleCounts?: ReadonlyMap<string, number>;
  autoRoleDelegation: boolean;
  togglingAutoDelegation?: boolean;
  loading?: boolean;
  error?: string | null;
  modelSelectionView?: ModelSelectionView | null;
  /** 当存在运行中的工作流或子智能体时，待命角色区自动折叠成单行，不抢首屏运行进度高度。 */
  hasActiveExecution: boolean;
  separated: boolean;
  /** 由外层 flex 容器控制常态/运行态重排顺序，保持单实例不卸载以保留展开态与焦点。 */
  orderClassName?: string;
  onToggleAutoDelegation?: (enabled: boolean) => void;
  onMentionRole?: (roleName: string) => void;
  onOpenRoleSettings?: () => void;
  onRetryLoad?: () => void;
}

export function ConversationRoleTeamSection({
  agents,
  activeRoleCounts = EMPTY_ACTIVE_ROLE_COUNTS,
  autoRoleDelegation,
  togglingAutoDelegation = false,
  loading = false,
  error = null,
  modelSelectionView = null,
  hasActiveExecution,
  separated,
  orderClassName,
  onToggleAutoDelegation,
  onMentionRole,
  onOpenRoleSettings,
  onRetryLoad,
}: ConversationRoleTeamSectionProps) {
  const { intl, locale } = useLCodeIntl();
  const [userOpenOverride, setUserOpenOverride] = useState<boolean | null>(null);
  const [showAllRoles, setShowAllRoles] = useState(false);
  const customRoleOrder = useRoleTeamOrderStore((state) => state.order);
  const setCustomRoleOrder = useRoleTeamOrderStore((state) => state.setOrder);
  const suppressClickRef = useRef(false);

  // 根因：在主点名 <button> 上挂载 KeyboardSensor 会劫持 Enter/Space 导致键盘用户无法点名。
  // 修复依据：仅注册 MouseSensor(6px 阈值)，桌面鼠标拖动顺手不误触点名，键盘 Enter/Space 始终触发点名，触屏滚动不被劫持。
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const orderedSpecialistRoles = useMemo(
    () => getEnabledSpecialistRoles(agents, customRoleOrder),
    [agents, customRoleOrder],
  );
  const displayRoles = useMemo(
    () => sortRolesWithActiveFirst(orderedSpecialistRoles, activeRoleCounts),
    [activeRoleCounts, orderedSpecialistRoles],
  );
  const activeSpecialistInstances = useMemo(() => {
    let total = 0;
    for (const role of orderedSpecialistRoles) {
      total += getRoleActiveInstanceCount(role, activeRoleCounts);
    }
    return total;
  }, [activeRoleCounts, orderedSpecialistRoles]);

  // 运行态/空闲态切换时重置手动展开覆盖，避免首次运行手动展开后导致后续工作流不再自动收紧。
  useEffect(() => {
    setUserOpenOverride(null);
  }, [hasActiveExecution]);

  // 无活动任务时默认展开；一旦工作流或子智能体开始运行，自动压紧为单行（标题仍显示活跃角色数，用户可点开）。
  const isOpen = userOpenOverride ?? !hasActiveExecution;
  const visibleRoles = showAllRoles
    ? displayRoles
    : displayRoles.slice(0, DEFAULT_VISIBLE_ROLE_COUNT);
  const hiddenCount = Math.max(0, displayRoles.length - visibleRoles.length);
  const visibleRoleIds = useMemo(
    () => visibleRoles.map((role) => normalizeRoleKey(role.name)),
    [visibleRoles],
  );
  // 有活跃角色临时置顶时暂停拖拽，防止临时置顶位被写回持久化顺序并产生弹回。
  const dragDisabled = !onMentionRole || activeSpecialistInstances > 0;

  const handleDragStart = () => {
    suppressClickRef.current = true;
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!dragDisabled && overId && activeId !== overId) {
      // 合并回完整持久化顺序，保留已禁用与其他工作区角色的既有排位。
      const nextOrder = mergeReorderedSubsetIntoOrder(
        customRoleOrder,
        orderedSpecialistRoles.map((role) => role.name),
        activeId,
        overId,
      );
      setCustomRoleOrder(nextOrder);
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 80);
  };

  const handleDragCancel = () => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 80);
  };

  const sectionTitle =
    hasActiveExecution && activeSpecialistInstances === 0
      ? intl.formatMessage({ id: "chat.statusPanel.standbyRoles" })
      : intl.formatMessage({ id: "chat.statusPanel.roles" });
  const autoDelegationHint = intl.formatMessage({
    id: autoRoleDelegation
      ? "chat.statusPanel.autoDelegationHintOn"
      : "chat.statusPanel.autoDelegationHintOff",
  });

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={(nextOpen) => {
        setUserOpenOverride(nextOpen === !hasActiveExecution ? null : nextOpen);
      }}
      data-status-section="roles"
      data-role-team-compacted={String(hasActiveExecution && !isOpen)}
      className={cn(
        "min-w-0 flex-none",
        separated && "border-t border-border pt-2",
        orderClassName,
      )}
    >
      <section className="min-w-0 flex-none">
        {/* 根因：非 Git 空工作区下角色区位于面板最顶部时，右上角悬浮的 ... 与最小化按钮会遮挡并劫持自动分工开关点击。
            修复依据：!separated（视觉首位）时为右侧预留 60px（pr-15）安全避让区，标题允许截断避免窄屏裁切开关。 */}
        <div
          className={cn(
            "mb-0.5 flex h-8 min-w-0 shrink-0 items-center gap-1.5 px-2",
            !separated && "pr-15",
          )}
        >
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-expanded={isOpen}
              data-status-section-trigger="roles"
              className="group flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            >
              <span className="min-w-0 truncate text-ui-base text-foreground-subtle">
                {sectionTitle}
              </span>
              {displayRoles.length > 0 ? (
                <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtlest">
                  {displayRoles.length}
                </span>
              ) : null}
              {activeSpecialistInstances > 0 ? (
                <span
                  data-testid="status-panel-roles-active-count"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-1.5 py-0.5 text-ui-xs font-medium tabular-nums text-success"
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-success"
                  />
                  <span>
                    {intl.formatMessage(
                      { id: "chat.statusPanel.activeRolesBadge" },
                      { count: String(activeSpecialistInstances) },
                    )}
                  </span>
                </span>
              ) : null}
              {isOpen ? (
                <ChevronDownIcon className="size-3.5 shrink-0 text-foreground-subtle opacity-70 transition-opacity group-hover:opacity-100" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtle opacity-70 transition-opacity group-hover:opacity-100" />
              )}
            </button>
          </CollapsibleTrigger>
          {onToggleAutoDelegation && displayRoles.length > 0 ? (
            <ControlHintTooltip title={autoDelegationHint} side="left">
              <button
                type="button"
                role="switch"
                aria-checked={autoRoleDelegation}
                disabled={togglingAutoDelegation}
                data-testid="status-panel-auto-delegation-toggle"
                onClick={() => onToggleAutoDelegation(!autoRoleDelegation)}
                className={cn(
                  "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-ui-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-50",
                  autoRoleDelegation
                    ? "border-border bg-selected text-foreground"
                    : "border-border/70 bg-surface text-foreground-subtlest hover:bg-hover hover:text-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    autoRoleDelegation ? "bg-success" : "bg-foreground-subtlest/60",
                  )}
                />
                <span>{intl.formatMessage({ id: "chat.statusPanel.autoDelegation" })}</span>
              </button>
            </ControlHintTooltip>
          ) : null}
        </div>

        <CollapsibleContent>
          <div
            data-status-section-scroll="roles"
            className="lcode-panel-scroll max-h-60 min-h-0 space-y-1.5 overflow-x-hidden overflow-y-auto px-1 pb-1"
          >
            {displayRoles.length > 0 ? (
              <>
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onDragCancel={handleDragCancel}
                >
                  <SortableContext items={visibleRoleIds} strategy={rectSortingStrategy}>
                    {/* 使用等宽双列网格铺满状态面板宽度，并支持桌面鼠标拖拽自定义摆放顺序。 */}
                    <div className="grid grid-cols-2 gap-1.5 px-1">
                      {visibleRoles.map((agent) => (
                        <SortableRoleCard
                          key={agent.id}
                          agent={agent}
                          activeCount={getRoleActiveInstanceCount(agent, activeRoleCounts)}
                          locale={locale}
                          modelSelectionView={modelSelectionView}
                          canMention={Boolean(onMentionRole)}
                          dragDisabled={dragDisabled}
                          suppressClickRef={suppressClickRef}
                          onMentionRole={onMentionRole}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
                {hiddenCount > 0 || showAllRoles || onOpenRoleSettings ? (
                  <div className="flex min-w-0 items-center gap-2 px-1 pt-0.5">
                    {hiddenCount > 0 || showAllRoles ? (
                      <button
                        type="button"
                        data-testid="status-panel-roles-expand"
                        onClick={() => setShowAllRoles((current) => !current)}
                        className="truncate rounded-md px-1 py-0.5 text-left text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                      >
                        {showAllRoles
                          ? intl.formatMessage({ id: "chat.statusPanel.showLessRoles" })
                          : intl.formatMessage(
                              { id: "chat.statusPanel.showMoreRoles" },
                              { count: String(hiddenCount) },
                            )}
                      </button>
                    ) : null}
                    {onOpenRoleSettings ? (
                      <button
                        type="button"
                        data-testid="status-panel-manage-roles"
                        onClick={onOpenRoleSettings}
                        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                      >
                        <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
                        <span>{intl.formatMessage({ id: "chat.statusPanel.manageRoles" })}</span>
                        <ChevronRightIcon className="size-3 shrink-0 opacity-75" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : loading ? (
              <div
                data-testid="status-panel-roles-loading"
                className="rounded-lg border border-border/60 bg-surface/40 px-2.5 py-2 text-ui-xs text-foreground-subtle"
              >
                {intl.formatMessage({ id: "chat.statusPanel.rolesLoadingHint" })}
              </div>
            ) : error ? (
              <div
                data-testid="status-panel-roles-error"
                className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-ui-xs text-foreground-subtle"
              >
                <span className="min-w-0 truncate">
                  {intl.formatMessage({ id: "chat.statusPanel.rolesLoadErrorHint" })}
                </span>
                {onRetryLoad ? (
                  <button
                    type="button"
                    data-testid="status-panel-roles-retry"
                    onClick={onRetryLoad}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs font-medium text-foreground transition-colors hover:bg-hover"
                  >
                    <RefreshCwIcon className="size-3 shrink-0" aria-hidden="true" />
                    <span>{intl.formatMessage({ id: "chat.statusPanel.rolesRetry" })}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2 rounded-lg border border-dashed border-border/80 bg-surface/40 px-2.5 py-2">
                <p className="text-ui-xs leading-4.5 text-foreground-subtle">
                  {intl.formatMessage({ id: "chat.statusPanel.rolesEmptyHint" })}
                </p>
                {onOpenRoleSettings ? (
                  <button
                    type="button"
                    data-testid="status-panel-configure-roles"
                    onClick={onOpenRoleSettings}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-ui-xs font-medium text-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                  >
                    <SparklesIcon className="size-3.5 shrink-0 text-foreground-subtle" />
                    <span>{intl.formatMessage({ id: "chat.statusPanel.configureRoles" })}</span>
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
