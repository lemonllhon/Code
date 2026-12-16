import type { ReactNode } from "react";
import { Bot, CopyPlus, RotateCcw, Trash2 } from "lucide-react";
import { TID_SUBAGENT_ROW, testId, type AgentColor, type AgentSummary } from "@lcode/shared";
import { isBuiltInSpecialistRoleName } from "@lcode/shared/specialist-role-presets";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Switch } from "@/components/ui/switch.js";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import {
  isReadOnlyRoleAgent,
  resolveRoleDisplayDescription,
} from "@/features/conversation/timeline/roleTeamPanelModel.js";
import { settingsResourceRowInteraction } from "@/features/settings/shell/settingsResourceRowInteraction.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { PluginStoreAvatar } from "./PluginStoreAvatar.js";
import type { StorePluginItem } from "./pluginStoreListing.js";
import {
  allowsAllTools,
  isBuiltInAgent,
  isEditableUserAgent,
  resolveSubagentModelLabel,
  supportsEnabledToggle,
  supportsModelOverride,
  toSubagentModelValue,
} from "./subagentOptions.js";

function AgentColorDot({ color }: { color?: AgentColor }) {
  return (
    <span
      className={cn(
        "inline-flex size-2 shrink-0 rounded-full",
        color ? SUBAGENT_COLOR_CLASS[color] : "bg-foreground-subtlest",
      )}
      aria-hidden="true"
    />
  );
}

function AgentBadge({ children, className }: { children: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex min-h-5 min-w-0 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border",
        className,
      )}
    >
      {/* inline-flex 容器自身不触发 text-overflow: ellipsis；内层 span 负责长模型名省略号截断。 */}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

export function AgentListRow({
  agent,
  pluginIconItem,
  isOperating,
  modelSelectGroups,
  modelOverrideControl,
  planRuleBadge,
  inheritParentActive = false,
  onCustomizeBuiltIn,
  onDelete,
  onEdit,
  onToggle,
}: {
  agent: AgentSummary;
  pluginIconItem?: Pick<StorePluginItem, "name" | "listing">;
  isOperating: boolean;
  modelSelectGroups: readonly ModelSelectGroup[];
  modelOverrideControl?: ReactNode;
  planRuleBadge?: string;
  inheritParentActive?: boolean;
  onCustomizeBuiltIn?: (agent: AgentSummary) => void;
  onDelete: (agent: AgentSummary) => void;
  onEdit: (agent: AgentSummary) => void;
  onToggle: (agent: AgentSummary, enabled: boolean) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const editable = isEditableUserAgent(agent);
  const overridesBuiltIn = editable && isBuiltInSpecialistRoleName(agent.name);
  const showEnabledToggle = supportsEnabledToggle(agent);
  const rowEditable = editable && !isOperating;
  const hasModelOverrideControl = supportsModelOverride(agent) && Boolean(modelOverrideControl);
  // 有覆盖控件的行由控件本身表达模型，不再重复显示模型徽标。
  const showModelBadge = !hasModelOverrideControl;
  const inheritModelLabel = intl.formatMessage({
    id: inheritParentActive ? "settings.plans.parent" : "settings.plans.auto",
  });
  const modelLabel = resolveSubagentModelLabel({
    inheritLabel: inheritModelLabel,
    modelGroups: modelSelectGroups,
    model: toSubagentModelValue(agent.modelSelection),
  });
  const toolCount = agent.tools?.length ?? 0;
  const isReadOnlyDisallowed = isReadOnlyRoleAgent(agent);
  const toolsLabel = isReadOnlyDisallowed
    ? intl.formatMessage({ id: "settings.subagents.roleTeam.readOnlyBadge" })
    : allowsAllTools(agent.tools)
      ? intl.formatMessage({ id: "settings.subagents.tools.all" })
      : intl.formatMessage({ id: "settings.subagents.toolsCount" }, { count: String(toolCount) });
  const displayName =
    agent.source === "plugin" && agent.name.includes(":")
      ? agent.name.slice(agent.name.indexOf(":") + 1)
      : agent.name;
  const localizedDescription = resolveRoleDisplayDescription(agent, locale);

  return (
    <div
      data-testid={testId(TID_SUBAGENT_ROW, agent.name)}
      className={cn(
        // 所有行在窄屏（320px–639px）统一双行堆叠，避免自定义行徽标与按钮挤扁名称列并被裁切。
        "grid cursor-default grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3 transition-colors sm:grid-cols-[auto_minmax(0,1fr)_auto]",
        rowEditable && "hover:bg-hover",
      )}
      {...settingsResourceRowInteraction(rowEditable ? () => onEdit(agent) : undefined)}
    >
      <div className="relative shrink-0" aria-hidden="true">
        {pluginIconItem ? (
          <PluginStoreAvatar
            item={pluginIconItem}
            className="size-9 rounded-lg border border-border/60 bg-surface"
            fallbackIcon={<Bot className="size-4" />}
          />
        ) : (
          <div className="flex size-9 items-center justify-center rounded-lg border border-border/60 bg-surface text-foreground-subtle">
            <Bot className="size-4" />
          </div>
        )}
        {agent.color ? (
          // 右下角颜色点之前溢出头像容器，会让列表行视觉高度变高。
          <span className="absolute -bottom-1 -right-1 inline-flex size-3.5 items-center justify-center rounded-full border border-card bg-card p-px leading-none">
            <AgentColorDot color={agent.color} />
          </span>
        ) : null}
      </div>

      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-ui-base font-medium text-foreground">{displayName}</span>
          {overridesBuiltIn ? (
            <SettingsStatusBadge tone="neutral">
              {intl.formatMessage({ id: "settings.subagents.roleTeam.overridesBuiltIn" })}
            </SettingsStatusBadge>
          ) : null}
          {planRuleBadge ? (
            <SettingsStatusBadge tone="brand">
              {intl.formatMessage(
                { id: "settings.plans.ruleOverrideBadge" },
                { rule: planRuleBadge },
              )}
            </SettingsStatusBadge>
          ) : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-ui-sm text-foreground-subtle">
          {localizedDescription || intl.formatMessage({ id: "settings.subagents.noDescription" })}
        </p>
      </div>

      <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-2 sm:col-span-1 sm:shrink-0 sm:flex-nowrap">
        {/* 将模型与工具权限徽标放在右侧固定对齐列，避免紧跟变长角色名导致每行错位参差。 */}
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          {showModelBadge ? (
            <AgentBadge className="min-w-20 max-w-40 justify-center">{modelLabel}</AgentBadge>
          ) : null}
          <AgentBadge className="min-w-20 justify-center whitespace-nowrap">
            {toolsLabel}
          </AgentBadge>
        </div>
        {hasModelOverrideControl ? modelOverrideControl : null}
        {showEnabledToggle ? (
          <Switch
            checked={agent.enabled}
            onCheckedChange={(enabled) => onToggle(agent, enabled)}
            disabled={isOperating}
            aria-label={intl.formatMessage(
              { id: "settings.subagents.toggleAria" },
              { name: agent.name },
            )}
          />
        ) : null}
        <div className="flex items-center gap-1">
          {!editable &&
          onCustomizeBuiltIn &&
          isBuiltInAgent(agent) &&
          isBuiltInSpecialistRoleName(agent.name) ? (
            <TooltipButton
              type="button"
              variant="ghost"
              size="icon-md"
              onClick={() => onCustomizeBuiltIn(agent)}
              disabled={isOperating}
              hint={intl.formatMessage({ id: "settings.subagents.roleTeam.customizeBuiltIn" })}
            >
              <CopyPlus className="size-3.5" aria-hidden="true" />
            </TooltipButton>
          ) : null}
          {editable ? (
            <TooltipButton
              type="button"
              variant="ghost"
              size="icon-md"
              onClick={() => void onDelete(agent)}
              disabled={isOperating}
              hint={intl.formatMessage({
                id: overridesBuiltIn
                  ? "settings.subagents.roleTeam.restoreBuiltIn"
                  : "common.delete",
              })}
            >
              {overridesBuiltIn ? (
                <RotateCcw className="size-3.5" aria-hidden="true" />
              ) : (
                <Trash2 className="size-3.5" aria-hidden="true" />
              )}
            </TooltipButton>
          ) : null}
        </div>
      </div>
    </div>
  );
}
