import { useEffect, useMemo, useState } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import type { AgentColor, AgentSummary } from "@lcode/shared";
import {
  findSpecialistRolePreset,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  SUBAGENT_COLOR_CLASS,
  resolveSubagentColorFromName,
} from "@/features/tool-calls/model/subagentColors.js";

const DEFAULT_VISIBLE_ROLE_COUNT = 6;

/** 内置专业角色在面板中的展示顺序：将最常用的设计/研发/审查 6 角色置前，展开后接测试/数据/调研/运维。 */
const ROLE_DISPLAY_ORDER = new Map<string, number>([
  ["product_manager", 0],
  ["architect", 1],
  ["ui_designer", 2],
  ["frontend", 3],
  ["backend", 4],
  ["reviewer", 5],
  ["tester", 6],
  ["database", 7],
  ["researcher", 8],
  ["devops", 9],
]);

export function isReadOnlyRoleAgent(
  agent: Pick<AgentSummary, "tools" | "disallowedTools">,
): boolean {
  const disallowed = new Set(agent.disallowedTools ?? []);
  if (disallowed.has("Edit") && disallowed.has("Write")) {
    return true;
  }
  if (agent.tools && !agent.tools.includes("*")) {
    const allowed = new Set(agent.tools);
    return !allowed.has("Edit") && !allowed.has("Write");
  }
  return false;
}

function specialistScopePriority(agent: AgentSummary): number {
  if (agent.scope === "workspace") return 3;
  if (agent.scope === "user" && agent.source === "user") return 2;
  if (agent.source === "plugin") return 1;
  return 0;
}

/** 筛选当前已启用的专业角色（排除 general-purpose / Explore 核心通用内置，按工作区 > 用户 > 插件 > 内置专业角色去重）。 */
export function getEnabledSpecialistRoles(agents: readonly AgentSummary[]): AgentSummary[] {
  const deduped = new Map<string, AgentSummary>();
  for (const agent of agents) {
    if (!agent.enabled || isCoreBuiltInSubagentName(agent.name)) continue;
    const key = agent.name.trim().toLowerCase();
    if (!key) continue;
    const existing = deduped.get(key);
    if (!existing || specialistScopePriority(agent) > specialistScopePriority(existing)) {
      deduped.set(key, agent);
    }
  }
  return [...deduped.values()].sort((left, right) => {
    if (left.scope === "workspace" && right.scope !== "workspace") return -1;
    if (right.scope === "workspace" && left.scope !== "workspace") return 1;
    const leftPresetRank = ROLE_DISPLAY_ORDER.get(left.name.trim().toLowerCase());
    const rightPresetRank = ROLE_DISPLAY_ORDER.get(right.name.trim().toLowerCase());
    // 用户自建的非内置命名角色排在内置 10 角色之前，内置角色按研发协作频次排序，避免按英文首字母把审查/测试/设计挤到折叠区。
    if (leftPresetRank === undefined && rightPresetRank !== undefined) return -1;
    if (rightPresetRank === undefined && leftPresetRank !== undefined) return 1;
    if (
      leftPresetRank !== undefined &&
      rightPresetRank !== undefined &&
      leftPresetRank !== rightPresetRank
    ) {
      return leftPresetRank - rightPresetRank;
    }
    return left.name.localeCompare(right.name);
  });
}

function resolveRoleDotClass(agent: AgentSummary): string {
  const color: AgentColor =
    agent.color ??
    findSpecialistRolePreset(agent.name)?.color ??
    resolveSubagentColorFromName(agent.name);
  return SUBAGENT_COLOR_CLASS[color];
}

function resolveRoleDisplayLabel(agent: AgentSummary, locale: string): string {
  const preset = findSpecialistRolePreset(agent.name);
  if (!preset) return agent.name;
  return locale.toLowerCase().startsWith("zh") ? preset.labelZh : preset.labelEn;
}

export interface ConversationRoleTeamSectionProps {
  agents: readonly AgentSummary[];
  autoRoleDelegation: boolean;
  togglingAutoDelegation?: boolean;
  /** 当存在运行中的工作流或子智能体时，待命角色区自动折叠成单行，不抢首屏运行进度高度。 */
  hasActiveExecution: boolean;
  separated: boolean;
  onToggleAutoDelegation?: (enabled: boolean) => void;
  onMentionRole?: (roleName: string) => void;
  onOpenRoleSettings?: () => void;
}

export function ConversationRoleTeamSection({
  agents,
  autoRoleDelegation,
  togglingAutoDelegation = false,
  hasActiveExecution,
  separated,
  onToggleAutoDelegation,
  onMentionRole,
  onOpenRoleSettings,
}: ConversationRoleTeamSectionProps) {
  const { intl, locale } = useLCodeIntl();
  const [userOpenOverride, setUserOpenOverride] = useState<boolean | null>(null);
  const [showAllRoles, setShowAllRoles] = useState(false);
  const specialistRoles = useMemo(() => getEnabledSpecialistRoles(agents), [agents]);

  // 修复：运行态/空闲态切换时重置手动展开覆盖，避免首次运行手动展开待命角色后导致后续工作流不再自动收紧。
  useEffect(() => {
    setUserOpenOverride(null);
  }, [hasActiveExecution]);

  // 无活动任务时默认展开；一旦工作流或子智能体开始运行，自动压紧为单行（用户仍可手动点开）。
  const isOpen = userOpenOverride ?? !hasActiveExecution;
  const visibleRoles = showAllRoles
    ? specialistRoles
    : specialistRoles.slice(0, DEFAULT_VISIBLE_ROLE_COUNT);
  const hiddenCount = Math.max(0, specialistRoles.length - visibleRoles.length);

  const sectionTitle = hasActiveExecution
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
      className={cn("min-w-0 flex-none", separated && "border-t border-border pt-2")}
    >
      <section className="min-w-0 flex-none">
        <div className="mb-0.5 flex h-8 min-w-0 shrink-0 items-center gap-1.5 px-2">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-expanded={isOpen}
              data-status-section-trigger="roles"
              className="group flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            >
              <span className="shrink-0 text-ui-base text-foreground-subtle">{sectionTitle}</span>
              {specialistRoles.length > 0 ? (
                <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtlest">
                  {specialistRoles.length}
                </span>
              ) : null}
              {isOpen ? (
                <ChevronDownIcon className="size-3.5 shrink-0 text-foreground-subtle opacity-70 transition-opacity group-hover:opacity-100" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtle opacity-70 transition-opacity group-hover:opacity-100" />
              )}
            </button>
          </CollapsibleTrigger>
          {onToggleAutoDelegation && specialistRoles.length > 0 ? (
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
          <div className="lcode-panel-scroll max-h-60 min-h-0 space-y-1.5 overflow-x-hidden overflow-y-auto px-1 pb-1">
            {specialistRoles.length > 0 ? (
              <>
                {/* 使用等宽双列网格铺满状态面板宽度，消除 flex-wrap 折行后右侧留白，并与标题行左右对齐。 */}
                <div className="grid grid-cols-2 gap-1.5 px-1">
                  {visibleRoles.map((agent) => {
                    const label = resolveRoleDisplayLabel(agent, locale);
                    const readOnly = isReadOnlyRoleAgent(agent);
                    const tooltipText = agent.description
                      ? `@${agent.name} · ${agent.description}`
                      : `@${agent.name}`;
                    return (
                      <ControlHintTooltip key={agent.id} title={tooltipText} side="left">
                        <button
                          type="button"
                          disabled={!onMentionRole}
                          data-testid={`status-panel-role-${agent.name}`}
                          aria-label={intl.formatMessage(
                            { id: "chat.statusPanel.mentionRoleAria" },
                            { name: agent.name },
                          )}
                          onClick={() => onMentionRole?.(agent.name)}
                          className={cn(
                            "flex h-7.5 w-full min-w-0 items-center gap-1.5 rounded-lg border border-border/70 bg-surface/65 px-2 text-left text-ui-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
                            onMentionRole
                              ? "cursor-pointer hover:border-border hover:bg-hover"
                              : "cursor-default opacity-70",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              resolveRoleDotClass(agent),
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                          {readOnly ? (
                            <span className="shrink-0 text-ui-xs text-foreground-subtlest">
                              {intl.formatMessage({ id: "chat.statusPanel.roleReadOnly" })}
                            </span>
                          ) : null}
                        </button>
                      </ControlHintTooltip>
                    );
                  })}
                </div>

                {hiddenCount > 0 || showAllRoles || onOpenRoleSettings ? (
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    {hiddenCount > 0 || showAllRoles ? (
                      <button
                        type="button"
                        onClick={() => setShowAllRoles((prev) => !prev)}
                        className="inline-flex h-7 min-w-0 items-center gap-1 rounded-lg px-1.5 text-left text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                      >
                        <span className="truncate">
                          {showAllRoles
                            ? intl.formatMessage({ id: "chat.statusPanel.showLessRoles" })
                            : intl.formatMessage(
                                { id: "chat.statusPanel.showMoreRoles" },
                                { count: String(hiddenCount) },
                              )}
                        </span>
                      </button>
                    ) : null}

                    {onOpenRoleSettings ? (
                      <button
                        type="button"
                        data-testid="status-panel-manage-roles"
                        onClick={onOpenRoleSettings}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-left text-ui-sm text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
                          !(hiddenCount > 0 || showAllRoles) && "w-full",
                        )}
                      >
                        <SlidersHorizontalIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">
                          {intl.formatMessage({ id: "chat.statusPanel.manageRoles" })}
                        </span>
                        <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-1.5 px-1">
                <p className="px-1 text-ui-sm leading-5 text-foreground-subtle">
                  {intl.formatMessage({ id: "chat.statusPanel.rolesEmptyHint" })}
                </p>
                {onOpenRoleSettings ? (
                  <button
                    type="button"
                    data-testid="status-panel-configure-roles"
                    onClick={onOpenRoleSettings}
                    className="flex h-8 w-full items-center gap-2 rounded-lg border border-border/70 bg-surface/60 px-2 text-left text-ui-sm font-medium text-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                  >
                    <SparklesIcon
                      className="size-3.5 shrink-0 text-foreground-subtle"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {intl.formatMessage({ id: "chat.statusPanel.configureRoles" })}
                    </span>
                    <ChevronRightIcon
                      className="size-3.5 shrink-0 text-foreground-subtle"
                      aria-hidden="true"
                    />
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
