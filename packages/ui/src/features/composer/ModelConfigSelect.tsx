/* eslint-disable max-lines -- 模型菜单同时维护触发器、模型项、provider family 连接方式子菜单和焦点恢复，拆开会增加受控 Dropdown 状态同步成本。 */
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select.js";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import { AlertCircle, CheckIcon, ChevronDownIcon, LoaderIcon, PackageIcon } from "lucide-react";
import {
  TID_CHAT_MODEL_SELECT_GROUP,
  TID_CHAT_MODEL_SELECT_ITEM,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  testId,
} from "@lcode/shared";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/shared/lib/pickerFocus.js";
import { RollingToolbarLabel } from "@/features/composer/toolbar/RollingToolbarLabel.js";
import { ModelInputCapabilityBadge } from "@/features/settings/providers/badges/ModelInputCapabilityBadge.js";
import { ModelBillingBadge } from "@/features/settings/providers/badges/ModelBillingBadge.js";
import type { ModelSelectQuotaDecorators } from "@/features/settings/providers/badges/ProviderQuotaBadge.js";
import type { ModelBilling } from "@lcode/shared";
import { useNarrowWebLayout } from "@/shared/hooks/useNarrowWebLayout.js";
import { useOwnerDocument } from "@/components/ui/owner-document.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export interface ModelSelectGroupItem {
  key: string;
  value: string;
  name: string;
  badgeLabel?: string;
  supportsVisionInput?: boolean;
  hasPromptBinding?: boolean;
  billing?: ModelBilling;
  modelId?: string;
}

interface ModelSelectConnectionOption {
  key: string;
  label: string;
  badgeLabel?: string;
  value: string;
  providerId: string;
  familyId: string;
  mode: "oauth" | "apiKey";
  disabled?: boolean;
}

export interface ModelSelectGroup {
  key: string;
  providerId?: string;
  label: string;
  labelBadge?: string;
  directItems?: boolean;
  selectedOptionKey?: string;
  connectionOptions?: ModelSelectConnectionOption[];
  items: ModelSelectGroupItem[];
}

export interface ModelSelectFooterAction {
  key: string;
  label: string;
  selected?: boolean;
  onSelect?: () => void;
}

const EMPTY_MODEL_SELECT_FOOTER_ACTIONS: readonly ModelSelectFooterAction[] = [];
export const MODEL_CONFIG_SELECT_BADGE_CLASS_NAME =
  "shrink-0 rounded-full bg-surface px-1 py-px text-ui-xs font-medium leading-normal text-foreground-subtle";
const MODEL_OPTION_GROUP_CLASS_NAME =
  "grid min-w-0 grid-cols-[minmax(0,1fr)_max-content_max-content_max-content] gap-x-2";
const MODEL_OPTION_ROW_CLASS_NAME =
  "col-span-full grid min-h-8 grid-cols-subgrid items-center gap-x-2 pl-2 pr-1 text-ui-base";

const isFamilyConnectionGroup = (
  group: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge">,
) =>
  group.key.startsWith("family:") ||
  Boolean(group.labelBadge?.trim()) ||
  (group.connectionOptions?.length ?? 0) > 0;
const shouldRenderModelGroupSeparator = (
  previousGroup: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge"> | undefined,
  currentGroup: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge">,
) =>
  Boolean(
    previousGroup &&
    (isFamilyConnectionGroup(previousGroup) || isFamilyConnectionGroup(currentGroup)),
  );
const isModelSelectGroupSelected = (
  group: Pick<ModelSelectGroup, "items">,
  normalizedValue: string,
) => group.items.some((item) => item.value === normalizedValue);
const getModelTriggerLabelClassName = ({
  labelVisibilityClassName,
  triggerLabelClassName,
}: {
  labelVisibilityClassName: string | undefined;
  triggerLabelClassName?: string;
}) =>
  triggerLabelClassName?.trim()
    ? triggerLabelClassName
    : cn("min-w-0 text-left", labelVisibilityClassName);

interface ModelConfigSelectProps {
  modelGroups: readonly ModelSelectGroup[];
  normalizedValue: string;
  triggerLabel: string;
  triggerLabelPrefix?: string;
  triggerLabelValue?: string;
  triggerLabelPrefixClassName?: string;
  showManageModelsAction: boolean;
  lockReasonMessage: string;
  isItemLocked: (candidateValue: string) => boolean;
  onValueChange: (value: string) => void;
  onConnectionValueChange?: (option: ModelSelectConnectionOption) => void;
  disabled?: boolean;
  tooltipTitle?: string;
  guideTooltipTitle?: ReactNode;
  guideTooltipOpen?: boolean;
  onGuideTooltipDismiss?: () => void;
  shortcutLabel?: string;
  triggerRef?: RefObject<HTMLSpanElement | null>;
  /** 传入时由调用方统一协调菜单；省略则保持组件原有的内部开关状态。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  openRequestKey?: number;
  pendingLabel?: string | null;
  pending?: boolean;
  labelVisibilityClassName?: string;
  indicatorClassName?: string;
  triggerClassName?: string;
  triggerIconClassName?: string;
  triggerLabelClassName?: string;
  triggerTestId?: string;
  formatTriggerLabel?: (label: string) => string;
  /** false 时把第一个 group 作为无 provider 层的扁平模型列表展示。 */
  showProviderLevel?: boolean;
  /** 覆盖 provider 二级模型菜单样式；缺省按内容扩展并保留最小宽度。 */
  providerSubmenuClassName?: string;
  footerActions?: readonly ModelSelectFooterAction[];
  manageModelsLabel?: string;
  onManageModels?: () => void;
  focusSelectorOnClose?: string | null;
  contentSide?: "top" | "bottom" | "left" | "right";
  contentAlign?: "start" | "center" | "end";
  /**
   * 排在所有分组之上的单选项（与分组之间隔一条线）。工作流「配置」弹层用它把「会话模型」放在第一位；
   * 缺省即无。
   */
  leadingItems?: readonly ModelSelectGroupItem[];
  /** 触发器里标签之后的小徽标（如「会话模型」「不可用」）；缺省即无。 */
  triggerBadge?: ReactNode;
  /** 模型列表与底部操作之间嵌入的面板区块（如 Composer 思考级别滑块）；缺省即无。 */
  embeddedSection?: ReactNode;
  /** 供应商与模型级的额度微标/子菜单头部装饰器（被动缓存 + 展开单家按需拉取）。 */
  quotaDecorators?: ModelSelectQuotaDecorators;
}

export const ModelConfigSelect = memo(function ModelConfigSelectComponent({
  modelGroups,
  normalizedValue,
  triggerLabel,
  triggerLabelPrefix,
  triggerLabelValue,
  triggerLabelPrefixClassName,
  showManageModelsAction,
  lockReasonMessage,
  isItemLocked,
  onValueChange,
  onConnectionValueChange,
  disabled,
  tooltipTitle,
  guideTooltipTitle,
  guideTooltipOpen = false,
  onGuideTooltipDismiss,
  shortcutLabel,
  triggerRef,
  open: controlledOpen,
  onOpenChange,
  openRequestKey = 0,
  pendingLabel,
  pending,
  labelVisibilityClassName = "hidden @xl/composer:inline-flex",
  indicatorClassName,
  triggerClassName,
  triggerIconClassName = "hidden",
  triggerLabelClassName: customTriggerLabelClassName,
  triggerTestId = TID_CHAT_MODEL_SELECT_TRIGGER,
  formatTriggerLabel,
  showProviderLevel,
  providerSubmenuClassName,
  footerActions = EMPTY_MODEL_SELECT_FOOTER_ACTIONS,
  manageModelsLabel,
  onManageModels,
  focusSelectorOnClose = '[data-testid="chat-input"]',
  contentSide = "top",
  contentAlign = "start",
  leadingItems,
  triggerBadge,
  embeddedSection,
  quotaDecorators,
}: ModelConfigSelectProps) {
  const { intl } = useLCodeIntl();
  const boundPromptLabel = intl.formatMessage({ id: "settings.prompts.boundModelBadge" });
  const ownerDocument = useOwnerDocument() ?? (typeof document !== "undefined" ? document : null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const narrow = useNarrowWebLayout(false);
  const lastOpenRequestKeyRef = useRef(openRequestKey);
  const hasSelectableModel = modelGroups.length > 0;
  // 闲时任务白名单只有一层模型值；只要存在 group 就强制展示 provider 层的话，
  // 下方已有的扁平模型分支永远不可达，也无法复用 New Task 模型选择器。
  const shouldShowProviderLevel = showProviderLevel ?? hasSelectableModel;
  const renderedTriggerDisplayLabel = formatTriggerLabel?.(triggerLabel) ?? triggerLabel;
  const renderedPendingLabel =
    pendingLabel && formatTriggerLabel ? formatTriggerLabel(pendingLabel) : pendingLabel;
  const currentTriggerLabel =
    pending && renderedPendingLabel ? renderedPendingLabel : renderedTriggerDisplayLabel;
  const currentTriggerTitle = pending && pendingLabel ? pendingLabel : triggerLabel;
  const triggerLabelClassName = getModelTriggerLabelClassName({
    labelVisibilityClassName,
    triggerLabelClassName: customTriggerLabelClassName,
  });

  const handlePopoverOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [controlledOpen, onOpenChange],
  );

  useEffect(() => {
    if (openRequestKey <= 0 || openRequestKey === lastOpenRequestKeyRef.current) return;
    lastOpenRequestKeyRef.current = openRequestKey;
    if (disabled) return;
    // 模型菜单是受控 DropdownMenu，快捷键不能依赖模拟 click 触发。
    // Tooltip/Dropdown 多层 asChild 合并 ref 时，click 可能找不到真实 trigger；这里直接打开菜单状态。
    handlePopoverOpenChange(true);
    triggerRef?.current?.focus();
  }, [disabled, handlePopoverOpenChange, openRequestKey, triggerRef]);

  const handleModelValueChange = onValueChange;
  const triggerAriaLabel =
    pending && pendingLabel ? pendingLabel : (tooltipTitle ?? currentTriggerTitle);

  const renderModelItem = useCallback(
    (item: ModelSelectGroupItem, group?: ModelSelectGroup) => {
      const itemLocked = isItemLocked(item.value);
      const itemSelected = item.value === normalizedValue;
      // React 的 key 不能跟随 props spread 传入，否则开发环境会在 CDP console 报警。
      const itemKey = item.key;
      const commonProps = {
        "data-model-option-locked": itemLocked ? "true" : undefined,
        "data-model-option-selected": itemSelected ? "true" : undefined,
        "data-testid": testId(TID_CHAT_MODEL_SELECT_ITEM, item.value),
        "data-checked": itemSelected ? "true" : undefined,
      } as const;
      const content = (
        <>
          <span className="flex min-w-0 items-center gap-2 text-left">
            <span
              className="min-w-0 flex-1 truncate"
              title={
                item.modelId && item.modelId !== item.name
                  ? `${item.name} (${item.modelId})`
                  : item.name
              }
            >
              {item.name}
            </span>
            {item.badgeLabel ? (
              <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>{item.badgeLabel}</span>
            ) : null}
            {item.hasPromptBinding ? (
              <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-px text-ui-xs font-medium leading-normal text-primary ring-1 ring-primary/25 ring-inset">
                {boundPromptLabel}
              </span>
            ) : null}
            {group ? quotaDecorators?.renderItemBadge(group, item) : null}
          </span>
          {/* 固定计费列即使左对齐仍会留下空白；subgrid 按本组实际标签共享列宽。 */}
          <span className="flex justify-end" data-model-capability-column>
            {item.supportsVisionInput ? <ModelInputCapabilityBadge /> : null}
          </span>
          <span className="flex min-w-0 justify-start" data-model-billing-column>
            <ModelBillingBadge billing={item.billing} />
          </span>
          {itemLocked ? (
            <span
              className="col-start-4 row-start-1 inline-flex items-center justify-end gap-1"
              data-model-status-column
            >
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className="inline-flex size-4 items-center justify-center rounded-full text-foreground-subtlest hover:text-foreground-subtle"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                    >
                      <AlertCircle className="size-4" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="right" align="center" sideOffset={6}>
                    {lockReasonMessage}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              {itemSelected ? <CheckIcon className="size-4 text-foreground-subtle" /> : null}
            </span>
          ) : null}
        </>
      );

      if (itemLocked) {
        return (
          <DropdownMenuItem
            key={itemKey}
            {...commonProps}
            className={cn(
              MODEL_OPTION_ROW_CLASS_NAME,
              "cursor-not-allowed text-foreground-subtlest data-[highlighted]:text-foreground-subtlest",
            )}
            onSelect={(event) => event.preventDefault()}
          >
            {content}
          </DropdownMenuItem>
        );
      }

      return (
        <DropdownMenuRadioItem
          key={itemKey}
          {...commonProps}
          value={item.value}
          className={cn(
            MODEL_OPTION_ROW_CLASS_NAME,
            // 原绝对定位的右侧预留会把菜单撑宽；勾选改用同一状态列，右侧仅留 pr-1。
            "[&>[data-slot=dropdown-menu-radio-item-indicator]]:static [&>[data-slot=dropdown-menu-radio-item-indicator]]:col-start-4 [&>[data-slot=dropdown-menu-radio-item-indicator]]:row-start-1 [&>[data-slot=dropdown-menu-radio-item-indicator]]:size-4 [&>[data-slot=dropdown-menu-radio-item-indicator]]:justify-self-end",
          )}
          onSelect={() => {
            handleModelValueChange(item.value);
            handlePopoverOpenChange(false);
          }}
        >
          {content}
        </DropdownMenuRadioItem>
      );
    },
    [
      boundPromptLabel,
      handleModelValueChange,
      handlePopoverOpenChange,
      isItemLocked,
      lockReasonMessage,
      normalizedValue,
      quotaDecorators,
    ],
  );

  const renderModelItems = useCallback(
    (items: readonly ModelSelectGroupItem[], group?: ModelSelectGroup) => (
      <DropdownMenuRadioGroup value={normalizedValue} className={MODEL_OPTION_GROUP_CLASS_NAME}>
        {items.map((item) => renderModelItem(item, group))}
      </DropdownMenuRadioGroup>
    ),
    [normalizedValue, renderModelItem],
  );

  const renderGroupLabel = useCallback(
    (group: ModelSelectGroup, options: { mutedLabel?: boolean } = {}) => (
      <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-left">
        <span
          className={cn(
            "min-w-0 whitespace-normal break-words text-ui-base",
            options.mutedLabel && "text-foreground-subtle",
          )}
          title={group.label}
        >
          {group.label}
        </span>
        {group.labelBadge ? (
          <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>{group.labelBadge}</span>
        ) : null}
        {quotaDecorators?.renderGroupBadge(group)}
      </span>
    ),
    [quotaDecorators],
  );

  const renderProviderConnectionHeader = useCallback(
    (group: ModelSelectGroup) => {
      const options = group.connectionOptions ?? [];
      if (options.length > 0) {
        const selectedOptionKey = group.selectedOptionKey ?? options[0]?.key;
        const selectedConnection =
          options.find((option) => option.key === selectedOptionKey) ?? options[0];
        return (
          <div className="flex min-h-8 items-center gap-2 px-2 py-1">
            <span
              className="min-w-0 flex-1 truncate text-left text-ui-sm font-medium text-foreground-subtlest"
              title={group.label}
            >
              {group.label}
            </span>
            <Select
              value={selectedOptionKey}
              onValueChange={(nextKey) => {
                const option = options.find((candidate) => candidate.key === nextKey);
                if (!option) {
                  return;
                }
                // 切换连接方式后需要保留外层模型菜单，方便用户继续选择刷新后的模型。
                onConnectionValueChange?.(option);
              }}
            >
              <SelectTrigger
                size="xs"
                variant="outline"
                className="min-w-0 shrink-0 gap-0.5 rounded-full pr-1.5 text-ui-sm text-foreground-subtle [&_svg]:size-3"
                data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                data-model-provider-key={group.key}
                onPointerDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <span className="max-w-28 truncate">
                  {selectedConnection?.badgeLabel ?? selectedConnection?.label ?? group.label}
                </span>
              </SelectTrigger>
              <SelectContent
                align="end"
                position="popper"
                className="w-max min-w-40 max-w-72"
                onCloseAutoFocus={(event) => event.preventDefault()}
              >
                {options.map((option) => (
                  <SelectItem
                    key={option.key}
                    value={option.key}
                    data-model-connection-option={option.key}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );
      }

      return null;
    },
    [onConnectionValueChange],
  );

  const renderedFooterActions = useMemo<ModelSelectFooterAction[]>(() => {
    const actions = [...footerActions];
    if (showManageModelsAction && manageModelsLabel) {
      actions.push({
        key: "manage-models",
        label: manageModelsLabel,
        onSelect: onManageModels,
      });
    }
    return actions;
  }, [footerActions, manageModelsLabel, onManageModels, showManageModelsAction]);

  const modelTrigger = (
    <DropdownMenuTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="default"
        disabled={disabled}
        data-chat-toolbar-popover-trigger="true"
        data-testid={triggerTestId}
        data-model-current-value={normalizedValue}
        aria-label={triggerAriaLabel}
        onClick={guideTooltipOpen ? onGuideTooltipDismiss : undefined}
        className={cn(
          "w-fit justify-between gap-1 rounded-lg pl-2 pr-1.5 text-ui-base whitespace-nowrap",
          triggerClassName,
        )}
      >
        <PackageIcon
          className={cn("pointer-events-none size-4 shrink-0 text-current", triggerIconClassName)}
          aria-hidden="true"
        />
        <span className={triggerLabelClassName} title={currentTriggerTitle}>
          <RollingToolbarLabel
            label={currentTriggerLabel}
            prefix={pending ? undefined : triggerLabelPrefix}
            prefixClassName={triggerLabelPrefixClassName}
            value={pending ? undefined : triggerLabelValue}
          />
        </span>
        {triggerBadge}
        {pending ? (
          <LoaderIcon className="pointer-events-none size-3.5 animate-spin text-foreground" />
        ) : null}
        {!pending && (
          <ChevronDownIcon
            className={cn(
              "pointer-events-none size-3.5 text-foreground-subtle",
              indicatorClassName,
            )}
          />
        )}
      </Button>
    </DropdownMenuTrigger>
  );

  const hasLeadingItems = leadingItems !== undefined && leadingItems.length > 0;
  const listBody = !open ? null : (
    <>
      {hasLeadingItems ? (
        <>
          {renderModelItems(leadingItems)}
          {hasSelectableModel ? <DropdownMenuSeparator /> : null}
        </>
      ) : null}
      {hasSelectableModel && shouldShowProviderLevel
        ? modelGroups.map((group, index) => {
            const groupSeparator = shouldRenderModelGroupSeparator(
              modelGroups[index - 1],
              group,
            ) ? (
              <DropdownMenuSeparator />
            ) : null;
            const groupSelected = isModelSelectGroupSelected(group, normalizedValue);
            // 窄屏并排子菜单不足以容纳名称和计费列；沿用同一分组数据直接展开，且仅对当前选中供应商按需拉取额度。
            if (group.directItems || narrow) {
              return (
                <Fragment key={group.key}>
                  {groupSeparator}
                  <div>
                    <DropdownMenuLabel
                      className="flex min-h-8 items-center px-2 py-1"
                      data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                      data-model-provider-key={group.key}
                    >
                      {renderGroupLabel(group)}
                    </DropdownMenuLabel>
                    {renderProviderConnectionHeader(group)}
                    {groupSelected ? quotaDecorators?.renderSubmenuHeader(group) : null}
                    {renderModelItems(group.items, group)}
                  </div>
                </Fragment>
              );
            }
            return (
              <Fragment key={group.key}>
                {groupSeparator}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger
                    className="min-h-8"
                    data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                    data-model-provider-key={group.key}
                    data-model-provider-selected={groupSelected ? "true" : undefined}
                  >
                    {renderGroupLabel(group)}
                    {groupSelected ? <CheckIcon className="size-4 text-foreground-subtle" /> : null}
                  </DropdownMenuSubTrigger>
                  {/* 子菜单须独立 Portal；父层的 transform/overflow 会裁掉窄屏子菜单。 */}
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent
                      className={cn(
                        "max-h-72 overflow-y-auto",
                        providerSubmenuClassName ??
                          "w-max min-w-[min(12rem,var(--radix-dropdown-menu-content-available-width))] max-w-(--radix-dropdown-menu-content-available-width)",
                      )}
                    >
                      {quotaDecorators?.renderSubmenuHeader(group)}
                      {renderModelItems(group.items, group)}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>
              </Fragment>
            );
          })
        : hasSelectableModel
          ? renderModelItems(modelGroups[0]?.items ?? [], modelGroups[0])
          : null}
    </>
  );
  const footerActionItems = !open
    ? null
    : renderedFooterActions.map((action) => (
        <DropdownMenuItem
          key={action.key}
          className="min-h-8 gap-2 px-2"
          data-model-footer-action={action.key}
          data-model-footer-action-selected={action.selected ? "true" : undefined}
          onSelect={() => {
            handlePopoverOpenChange(false);
            action.onSelect?.();
          }}
        >
          <span className="min-w-0 flex-1 truncate">{action.label}</span>
          {action.selected ? <CheckIcon className="size-4 text-foreground-subtle" /> : null}
        </DropdownMenuItem>
      ));

  return (
    <DropdownMenu open={open} onOpenChange={handlePopoverOpenChange}>
      {tooltipTitle ? (
        <ControlHintTooltip
          title={guideTooltipOpen && guideTooltipTitle ? guideTooltipTitle : tooltipTitle}
          shortcut={guideTooltipOpen ? undefined : shortcutLabel}
          triggerRef={triggerRef}
          open={guideTooltipOpen ? true : undefined}
          className={guideTooltipOpen ? "bg-background py-0.5 pr-0.5 pl-2" : undefined}
        >
          {modelTrigger}
        </ControlHintTooltip>
      ) : (
        modelTrigger
      )}
      {open ? (
        <DropdownMenuContent
          className={cn(
            embeddedSection
              ? "w-max min-w-56 max-w-[min(20rem,calc(100vw-2rem))]"
              : shouldShowProviderLevel
                ? "w-max min-w-48 max-w-[calc(100vw-2rem)]"
                : "w-max min-w-64 max-w-[calc(100vw-2rem)] max-h-72 overflow-y-auto",
          )}
          align={contentAlign}
          side={contentSide}
          onCloseAutoFocus={(event) => {
            if (!focusSelectorOnClose) return;
            event.preventDefault();
            if (
              !shouldRestoreChatInputFocusAfterPickerClose({
                isCoarseTouchDevice: isCoarseTouchDevice(),
              })
            ) {
              return;
            }
            // 聊天输入框的 data-testid 挂在 contenteditable 自身上；悬浮窗沿同一 document 查找。
            ownerDocument?.querySelector<HTMLElement>(focusSelectorOnClose)?.focus();
          }}
        >
          {embeddedSection ? (
            <>
              <div className="flex min-h-8 flex-1 flex-col gap-0.5 overflow-y-auto">{listBody}</div>
              <div className="shrink-0 bg-menu">
                {hasSelectableModel || hasLeadingItems ? <DropdownMenuSeparator /> : null}
                {embeddedSection}
                {renderedFooterActions.length > 0 ? (
                  <>
                    <DropdownMenuSeparator />
                    {footerActionItems}
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <>
              {listBody}
              {renderedFooterActions.length > 0 ? (
                <div className="sticky bottom-0 z-10 bg-menu after:absolute after:left-0 after:top-full after:h-1 after:w-full after:bg-menu after:content-['']">
                  {hasSelectableModel ? <DropdownMenuSeparator /> : null}
                  {footerActionItems}
                </div>
              ) : null}
            </>
          )}
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  );
});
