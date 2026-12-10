import { Library } from "lucide-react";
import { useCallback, useMemo, type ReactNode } from "react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import { FallbackToolCallBlock } from "./FallbackToolRenderer.js";
import { readListSavedWorkflowsResult } from "./listSavedWorkflowsData.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";

const LIST_SAVED_WORKFLOWS_TOOL_ICON = (
  <Library className="size-4 shrink-0 text-foreground-subtle" />
);

function WorkflowTemplateItemRow({
  name,
  path,
  description,
  argNames,
  badge,
}: {
  name: string;
  path: string | undefined;
  description: string | undefined;
  argNames: readonly string[];
  badge: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span
          className="min-w-0 truncate font-mono text-ui-base text-foreground-subtle"
          title={path ?? name}
        >
          {name}
        </span>
        {badge}
      </div>
      {description === undefined ? null : (
        <p className="min-w-0 whitespace-pre-wrap break-words text-ui-sm text-foreground-subtlest">
          {description}
        </p>
      )}
      {argNames.length === 0 ? null : (
        <div className="flex min-w-0 flex-wrap gap-1 pt-0.5">
          {argNames.map((argName) => (
            <span
              key={argName}
              className="rounded-xs border border-border px-1.5 py-0.5 font-mono text-ui-xs leading-none text-foreground-subtlest"
            >
              {argName}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * ListSavedWorkflows 的聊天卡。
 *
 * 为什么值得一个专用 renderer：这个工具名没登记在 shared 的已知工具表里，通用路径是
 * `FallbackToolCallBlock`，而它的默认 display model 没有 inlinePreview，于是会把
 * `JSON.stringify(toolCall)` 整包摊进聊天区——对这个工具正好是最坏情况，因为那包 JSON
 * 就是全部工作流的 description / whenToUse / args 声明。
 *
 * 卡片只回答「有哪些、干什么用」；脚本本体本来就不在结果里（spec：一次列举不该把 20 段脚本
 * 灌进上下文）。坏文件单独一行——它们是**刻意可见**的，不静默跳过。
 */
export function ListSavedWorkflowsToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const { toolCall } = context.toolCallNode;

  const result = useMemo(() => readListSavedWorkflowsResult(toolCall), [toolCall]);

  const kindLabel = intl.formatMessage({
    id: context.isRunning
      ? "chat.toolCall.workflow.list.listing"
      : toolCall.status === "failed"
        ? "chat.toolCall.workflow.list.failed"
        : "chat.toolCall.workflow.list.listed",
  });
  const scopeProjectLabel = intl.formatMessage({
    id: "chat.permission.workflow.saved.scope.project",
  });
  const scopeGlobalLabel = intl.formatMessage({ id: "chat.toolCall.workflow.scope.global" });
  const scopePluginLabel = intl.formatMessage({ id: "chat.toolCall.workflow.scope.plugin" });
  const emptyLabel = intl.formatMessage({ id: "chat.toolCall.workflow.list.empty" });
  const emptyHint = intl.formatMessage({ id: "chat.toolCall.workflow.list.emptyHint" });
  const truncatedLabel = intl.formatMessage({ id: "chat.toolCall.workflow.list.truncated" });
  const hasResult =
    !context.isRunning && toolCall.status !== "failed" && toolCall.status !== "stopped";

  const workflowCount = result?.workflows.length ?? 0;
  const templateCount = result?.templates.length ?? 0;
  // 根因：此前仅统计 workflows 数量，忽略启用插件提供的只读内置模板，导致仅有内置模板时
  // 卡片头部与正文误显示空态提示。修复依据：将内置模板计入可用总数并在正文单独标明来源。
  const totalCount = workflowCount + templateCount;
  const invalidCount = result?.invalid.length ?? 0;
  const truncated = result?.truncated === true;
  const isEmpty = hasResult && totalCount === 0 && invalidCount === 0 && !truncated;
  // 截断只说明已展示条数，不能把有界 display 的长度冒充模板总数。
  const countLabel = intl.formatMessage(
    {
      id: truncated
        ? totalCount === 1
          ? "chat.toolCall.workflow.list.partialCountOne"
          : "chat.toolCall.workflow.list.partialCount"
        : totalCount === 1
          ? "chat.toolCall.workflow.list.countOne"
          : "chat.toolCall.workflow.list.count",
    },
    { count: totalCount },
  );
  const invalidLabel = intl.formatMessage(
    {
      id:
        invalidCount === 1
          ? "chat.toolCall.workflow.list.invalidOne"
          : "chat.toolCall.workflow.list.invalid",
    },
    { count: invalidCount },
  );

  // ToolLayout 是 memo 组件：内联 JSX prop 每次渲染都是新引用，会让记忆化失效。
  const primaryText = useMemo(
    () => (
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-foreground-subtlest">
        <span className="truncate">
          {isEmpty ? emptyLabel : totalCount === 0 && invalidCount > 0 ? invalidLabel : countLabel}
        </span>
        {truncated ? <span className="text-ui-xs">{truncatedLabel}</span> : null}
      </span>
    ),
    [
      countLabel,
      emptyLabel,
      invalidCount,
      invalidLabel,
      isEmpty,
      totalCount,
      truncated,
      truncatedLabel,
    ],
  );

  const renderContent = useCallback(() => {
    if (!result || !hasResult) {
      return null;
    }

    return (
      <div className="mb-2 space-y-2" data-saved-workflow-list="true">
        {result.workflows.map((workflow) => (
          <WorkflowTemplateItemRow
            key={workflow.path ?? workflow.name}
            name={workflow.name}
            path={workflow.path}
            description={workflow.description}
            argNames={workflow.argNames}
            badge={
              workflow.scope === "global" ? (
                <span
                  data-workflow-scope-tag="global"
                  className="shrink-0 rounded-xs border border-border px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest"
                >
                  {scopeGlobalLabel}
                </span>
              ) : (
                <span className="shrink-0 text-ui-xs text-foreground-subtlest">
                  {workflow.scope === "project" ? scopeProjectLabel : workflow.scope}
                </span>
              )
            }
          />
        ))}

        {result.templates.map((template) => (
          <WorkflowTemplateItemRow
            key={template.path ?? `plugin:${template.name}`}
            name={template.name}
            path={template.path}
            description={template.description}
            argNames={template.argNames}
            badge={
              <span
                data-workflow-template-source="plugin"
                className="shrink-0 rounded-xs border border-border px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest"
              >
                {template.pluginName
                  ? intl.formatMessage(
                      { id: "chat.toolCall.workflow.scope.pluginNamed" },
                      { plugin: template.pluginName },
                    )
                  : scopePluginLabel}
              </span>
            }
          />
        ))}

        {isEmpty ? (
          <div className="space-y-1 text-ui-sm text-foreground-subtlest">
            <p>{emptyLabel}</p>
            <p>{emptyHint}</p>
          </div>
        ) : null}
        {truncated ? <p className="text-ui-sm text-foreground-subtlest">{truncatedLabel}</p> : null}

        {result.invalid.length === 0 ? null : (
          <div className="space-y-0.5 rounded-lg border border-warning/40 px-2.5 py-2">
            <p className="text-ui-sm text-warning">{invalidLabel}</p>
            {result.invalid.map((entry) => (
              <p
                key={entry.path}
                className="min-w-0 whitespace-pre-wrap break-all font-mono text-ui-xs text-foreground-subtlest"
                title={entry.reason ?? entry.path}
              >
                {entry.path}
                {entry.reason ? ` — ${entry.reason}` : ""}
              </p>
            ))}
          </div>
        )}
      </div>
    );
  }, [
    emptyHint,
    emptyLabel,
    hasResult,
    intl,
    invalidLabel,
    isEmpty,
    result,
    scopeGlobalLabel,
    scopePluginLabel,
    scopeProjectLabel,
    truncated,
    truncatedLabel,
  ]);

  // 读不出结构化结果（老会话、失败、降级路径）就交回通用卡，而不是画一张空列表。
  if (!result || !hasResult) {
    return (
      <FallbackToolCallBlock
        {...context}
        iconOverride={LIST_SAVED_WORKFLOWS_TOOL_ICON}
        kindLabelOverride={context.kindLabelOverride ?? kindLabel}
      />
    );
  }

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={LIST_SAVED_WORKFLOWS_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={context.canToggle ?? true}
        forceOpen={context.forceOpen ?? false}
        kindLabel={context.kindLabelOverride ?? kindLabel}
        sourceLabel={context.sourceLabel}
        primaryText={primaryText}
        statusLabel={context.statusLabel}
        statusTooltip={context.errorText}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={context.isRunning}
        title={toolCall.title}
        renderContent={renderContent}
      />
      <ToolSnapshotFieldNotice
        refs={toolCall.snapshotRefs ?? []}
        onLoadFullToolCallFields={
          context.onLoadFullToolCallFields
            ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
            : undefined
        }
      />
    </>
  );
}
