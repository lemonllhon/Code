/* oxlint-disable max-lines -- 输入壳同时收口 Lexical 同步、拖拽和工具栏插槽，暂不拆组件。 */
// 输入展示壳：纯 props 组件、无 store/协议依赖；mention 面板通过 enableMentionPanel 透传。
import type { DragEventHandler, FormEventHandler, MutableRefObject, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { TID_CHAT_SEND_BUTTON } from "@lcode/shared";
import { ArrowUpIcon, Hand, XIcon } from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { cn } from "@/shared/lib/utils.js";
import {
  LexicalChatInput,
  type ChatComposerPasteEvent,
  type LexicalChatInputHandle,
} from "@/features/composer/LexicalChatInput.js";
import type { ComposerPredictionControl } from "@/features/composer/hooks/useComposerPrediction.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { AppSlashCommand } from "@/features/composer/slash-commands/slashCommandHelpers.js";
import {
  hasWorkspaceFileDragPayload,
  readWorkspaceFileDragPayload,
} from "@/features/file-explorer/model/workspaceFileDrag.js";
import { appendWorkspaceFileMentionToComposer } from "@/features/file-explorer/model/workspaceFileComposer.js";
import { usePromptEditorDragState } from "./usePromptEditorDragState.js";
import { PromptEditorFocusRef, runAfterFrame, useEditorCancelShortcut } from "./editorFocus.js";
import { ChatPromptActionMenu } from "./ChatPromptActionMenu.js";
import { DispatchMentionContext } from "../orchestration/dispatchMentions.js";
import { OrchestrationFocusBar } from "../orchestration/OrchestrationFocusBar.js";
import { OrchestrationPanel } from "../orchestration/OrchestrationPanel.js";
import type { ComposerOrchestration } from "../orchestration/useComposerOrchestration.js";
import { PromptTriggerPanelHost } from "./PromptTriggerPanelHost.js";
import { useComposerToolbarFit } from "./useComposerToolbarFit.js";
import {
  ComposerModelSparks,
  resolveActiveComposerEmphasis,
  type ComposerModelEmphasisState,
} from "./ComposerModelSparks.js";
import "./promptBarSurface.css";

export function ChatPromptEditor({
  orchestration,
  workspacePath,
  workspaceIdentity,
  fileWorkspacePath,
  fileWorkspaceIdentity,
  fileSourceFolderPaths,
  taskId,
  skillCatalogSessionId,
  initialValue,
  syncInitialValueOnMount = true,
  placeholder,
  prediction,
  disabled = false,
  disabledReason,
  submitting = false,
  submitDisabled = false,
  allowSubmitWhenEmpty = false,
  enterSubmits = true,
  submitLabel,
  cancelLabel,
  showMentionButton = false,
  showSlashButton = false,
  enableWorkspaceFileDrop = false,
  enableExternalFileDrop = false,
  isDraggingOver = false,
  dragAttachmentHint,
  topContent,
  leadingActions,
  trailingActions,
  attachmentAction,
  betweenCancelAndSubmitAction,
  submitControl,
  onStatusBarContainerChange,
  reserveStatusBarSlot = false,
  statusBarPosition = "inside",
  inputTestId,
  shellTestId,
  submitTestId,
  cancelTestId,
  inputApiRef,
  onModeSwitchContainerChange,
  triggerPanelContainer,
  promptHistory,
  className,
  shellClassName,
  modelEmphasis = 0,
  presentation = "default",
  compactPlaceholder = false,
  onChange,
  onSubmit,
  onModifiedSubmit,
  onCancel,
  onFocus,
  onWhiteboardMentionSelected,
  onPaste,
  onDragOver,
  onDragLeave,
  onDrop,
  excludedSlashCommandNames,
  appSlashCommands,
  enableMentionPanel,
  enableSlashPanel,
  enableActionMenuQuickCommands = true,
}: {
  orchestration?: ComposerOrchestration;
  workspacePath: string;
  workspaceIdentity?: string;
  fileWorkspacePath?: string;
  fileWorkspaceIdentity?: string;
  fileSourceFolderPaths?: readonly string[];
  taskId: string | null;
  /** 仅供 Composer Skill catalog；可为草稿的 prewarm Session。 */
  skillCatalogSessionId?: string | null;
  initialValue?: string;
  syncInitialValueOnMount?: boolean;
  placeholder?: string;
  prediction?: ComposerPredictionControl;
  disabled?: boolean;
  disabledReason?: string;
  submitting?: boolean;
  submitDisabled?: boolean;
  allowSubmitWhenEmpty?: boolean;
  enterSubmits?: boolean;
  submitLabel: string;
  cancelLabel?: string;
  showMentionButton?: boolean;
  showSlashButton?: boolean;
  enableWorkspaceFileDrop?: boolean;
  enableExternalFileDrop?: boolean;
  isDraggingOver?: boolean;
  dragAttachmentHint?: string;
  topContent?: ReactNode;
  leadingActions?: ReactNode;
  /** 配置控件属于非主动作滚动区，宽屏仍靠右；submitControl 只承载固定的发送/停止。 */
  trailingActions?: ReactNode;
  attachmentAction?: {
    label: string;
    onSelect: () => void;
    testId?: string;
    menuItemTestId?: string;
  };
  /** 行内编辑专用：固定插在取消与主提交之间的第二动作。 */
  betweenCancelAndSubmitAction?: ReactNode;
  submitControl?: ReactNode;
  /** 仅提供原生状态栏布局插槽，不持有会话数据。 */
  onStatusBarContainerChange?: (container: HTMLDivElement | null) => void;
  reserveStatusBarSlot?: boolean;
  statusBarPosition?: "inside" | "below" | "above";
  inputTestId?: string;
  shellTestId?: string;
  submitTestId?: string;
  cancelTestId?: string;
  inputApiRef?: MutableRefObject<LexicalChatInputHandle | null>;
  onModeSwitchContainerChange?: (container: HTMLSpanElement | null) => void;
  triggerPanelContainer?: HTMLElement | null;
  promptHistory?: readonly string[];
  className?: string;
  shellClassName?: string;
  /** 当前模型/档位的纯视觉投影；选择仍由调用方 Composer 拥有。 */
  modelEmphasis?: number | ComposerModelEmphasisState;
  presentation?: "default" | "prompt-bar" | "inline-edit";
  compactPlaceholder?: boolean;
  onChange?: (value: string) => void;
  // 适配：返回 false 表示业务层拒绝/延迟本次提交，Lexical 不自行 reset（草稿保留）。
  onSubmit: (value: string) => boolean | void;
  onModifiedSubmit?: (value: string) => boolean | void;
  onCancel?: () => void;
  onFocus?: () => void;
  onWhiteboardMentionSelected?: (boardId: string) => void | Promise<void>;
  onPaste?: (event: ChatComposerPasteEvent) => void;
  onDragOver?: DragEventHandler<HTMLDivElement>;
  onDragLeave?: DragEventHandler<HTMLDivElement>;
  onDrop?: DragEventHandler<HTMLDivElement>;
  excludedSlashCommandNames?: readonly string[];
  /** App 层本地斜杠命令（透传 LexicalChatInput）。 */
  appSlashCommands?: readonly AppSlashCommand[];
  /** mention 面板开关（透传 LexicalChatInput）。 */
  enableMentionPanel?: boolean;
  /** slash 面板开关（透传 LexicalChatInput）。 */
  enableSlashPanel?: boolean;
  /** `+` 菜单中的会话级快捷命令；受限输入面可只保留附件动作。 */
  enableActionMenuQuickCommands?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const toolbarRef = useComposerToolbarFit();
  const internalInputApiRef = useRef<LexicalChatInputHandle | null>(null);
  const resolvedInputApiRef = inputApiRef ?? internalInputApiRef;
  const [formElement, setFormElement] = useState<HTMLFormElement | null>(null);
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const resolvedTriggerPanelContainer = triggerPanelContainer ?? panelHost;
  const latestTextRef = useRef(initialValue ?? "");
  const hasSyncedInitialValueRef = useRef(false);
  const {
    externalFileDragging,
    internalDragging,
    setExternalFileDragging,
    setInternalDragging,
    setWorkspaceFileDragging,
    workspaceFileDragging,
  } = usePromptEditorDragState({
    enableExternalFileDrop,
    enableWorkspaceFileDrop,
  });
  const actionMenuTitle = intl.formatMessage({ id: "chat.composer.actionMenu" });
  const workspaceFileDragHint = intl.formatMessage({ id: "chat.composer.workspaceFileDragHint" });
  const hasActionMenu = Boolean(attachmentAction) || showMentionButton || showSlashButton;

  useEffect(() => {
    if (!syncInitialValueOnMount) {
      return;
    }
    if (initialValue === undefined) {
      return;
    }
    if (hasSyncedInitialValueRef.current) {
      return;
    }
    hasSyncedInitialValueRef.current = true;

    latestTextRef.current = initialValue;
    runAfterFrame(() => {
      // task 草稿恢复时外层 input state 已经更新，但 Lexical 内部文本不会自动跟随 props。
      // 同时普通打字也会更新 input prop，必须先比较当前编辑器文本，避免每个字符都程序化重写编辑器。
      if (resolvedInputApiRef.current?.getMarkdown() === initialValue) {
        return;
      }
      resolvedInputApiRef.current?.setText(initialValue);
    });
  }, [initialValue, resolvedInputApiRef, syncInitialValueOnMount]);

  const handleTextChange = useCallback(
    (value: string) => {
      latestTextRef.current = value;
      onChange?.(value);
    },
    [onChange],
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    (event) => {
      event.preventDefault();
      onSubmit(resolvedInputApiRef.current?.getMarkdown() ?? latestTextRef.current);
    },
    [onSubmit, resolvedInputApiRef],
  );

  const handleKeyDown = useEditorCancelShortcut(onCancel, submitting);

  const handleEditorSubmit = useCallback(
    // 适配：透传业务层返回值（false = 不 reset 编辑器，草稿保留），
    // 吞掉返回值会让 Enter 路径总是清空。
    (value: string) => onSubmit(value),
    [onSubmit],
  );

  const handleDragOver: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const hasWorkspaceFilePayload =
        enableWorkspaceFileDrop && hasWorkspaceFileDragPayload(event.dataTransfer);
      if (hasWorkspaceFilePayload) {
        // 浏览器在 dragover 阶段通常只暴露 dataTransfer.types，不保证能读到 getData 内容。
        // 之前用完整 payload 判断，导致编辑输入框 drop 可用但 hover 状态不亮。
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setWorkspaceFileDragging(true);
        setInternalDragging(true);
        return;
      }
      if (enableExternalFileDrop && Array.from(event.dataTransfer.types).includes("Files")) {
        setExternalFileDragging(true);
      }

      onDragOver?.(event);
    },
    [enableExternalFileDrop, enableWorkspaceFileDrop, onDragOver],
  );

  const handleDragLeave: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const nextTarget = event.relatedTarget;
      if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
        return;
      }

      setInternalDragging(false);
      onDragLeave?.(event);
    },
    [onDragLeave],
  );

  const handleDrop: DragEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const workspaceFilePayload = enableWorkspaceFileDrop
        ? readWorkspaceFileDragPayload(event.dataTransfer)
        : null;
      if (workspaceFilePayload) {
        // file tree 拖拽不是系统文件，不能走附件分支；
        // 这里统一转换成和 @ 文件一致的 mention，避免 contenteditable 插入纯文本。
        event.preventDefault();
        // 用户消息编辑器嵌套在 ChatView drop target 内；消费后必须停止冒泡，
        // 否则同一条 mention 还会被底部主输入框再次接收。
        event.stopPropagation();
        setInternalDragging(false);
        setWorkspaceFileDragging(false);
        const currentMarkdown = resolvedInputApiRef.current?.getMarkdown() ?? latestTextRef.current;
        appendWorkspaceFileMentionToComposer({
          inputApiRef: resolvedInputApiRef,
          currentMarkdown,
          payload: workspaceFilePayload,
          workspacePath: fileWorkspacePath ?? workspacePath,
          workspaceIdentity: fileWorkspacePath ? fileWorkspaceIdentity : workspaceIdentity,
          onTextChange: handleTextChange,
        });
        return;
      }

      setInternalDragging(false);
      setWorkspaceFileDragging(false);
      setExternalFileDragging(false);
      onDrop?.(event);
    },
    [
      enableWorkspaceFileDrop,
      handleTextChange,
      onDrop,
      resolvedInputApiRef,
      fileWorkspacePath,
      fileWorkspaceIdentity,
      workspaceIdentity,
      workspacePath,
    ],
  );

  // file tree 拖进编辑框走 mention 插入；拖拽开始即点亮可投放态。
  const isWorkspaceFileDropActive = workspaceFileDragging || internalDragging;
  const isExternalFileDropActive = externalFileDragging || isDraggingOver;
  const draggingOverlayHint = isWorkspaceFileDropActive
    ? workspaceFileDragHint
    : isExternalFileDropActive
      ? dragAttachmentHint
      : undefined;
  const emphasis = resolveActiveComposerEmphasis(modelEmphasis, disabled, submitting);
  const isInlineEdit = presentation === "inline-edit";

  return (
    <form
      ref={setFormElement}
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      className={cn("relative", className)}
    >
      {triggerPanelContainer ? null : (
        <PromptTriggerPanelHost anchorElement={formElement} onContainerChange={setPanelHost} />
      )}
      {/* 上方按整个输入卡片定位；新草稿不挂用量内容，空插槽也不保留间距。 */}
      {statusBarPosition === "above" && onStatusBarContainerChange ? (
        <div
          ref={onStatusBarContainerChange}
          className={cn("mb-1 min-w-0", reserveStatusBarSlot ? "min-h-[1.625rem]" : "empty:hidden")}
          data-composer-statusbar-slot="above"
        />
      ) : null}
      <div
        data-testid={shellTestId}
        data-composer-model-emphasis={emphasis.active ? "true" : "false"}
        data-thought-tier={emphasis.tier}
        style={emphasis.style}
        data-composer-presentation={presentation}
        data-composer-drop-active={
          isWorkspaceFileDropActive || isExternalFileDropActive ? "true" : undefined
        }
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "chat-prompt-shell relative flex flex-col overflow-hidden rounded-2xl border p-3",
          presentation === "default"
            ? "gap-3 border-input-border bg-input transition-colors hover:border-input-border-hover focus-within:!border-input-border-focused focus-within:bg-input-focused"
            : "gap-2",
          (isWorkspaceFileDropActive || isExternalFileDropActive) &&
            "border-brand bg-input-focused ring-1 ring-brand/30",
          shellClassName,
        )}
      >
        {emphasis.active ? (
          <ComposerModelSparks intensity={emphasis.strength} tier={emphasis.tier} />
        ) : null}
        {draggingOverlayHint ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-accent/55 backdrop-blur-sm">
            <div className="flex items-center gap-2 rounded-full border border-border bg-accent px-4 py-2 text-ui-base text-foreground shadow-sm">
              <Hand className="size-4 text-foreground" />
              <span>{draggingOverlayHint}</span>
            </div>
          </div>
        ) : null}

        {orchestration?.enabled ? (
          <OrchestrationPanel control={orchestration} disabled={disabled} />
        ) : null}
        {orchestration?.enabled ? <OrchestrationFocusBar control={orchestration} /> : null}
        <PromptEditorFocusRef value={resolvedInputApiRef}>{topContent}</PromptEditorFocusRef>
        <DispatchMentionContext.Provider value={orchestration?.mentions}>
          <LexicalChatInput
            placeholder={placeholder}
            prediction={prediction}
            disabled={disabled}
            submitDisabled={submitDisabled}
            allowSubmitWhenEmpty={allowSubmitWhenEmpty}
            enterSubmits={enterSubmits}
            onSubmit={handleEditorSubmit}
            onModifiedSubmit={onModifiedSubmit}
            onChange={handleTextChange}
            onFocus={onFocus}
            triggerPanelContainer={resolvedTriggerPanelContainer}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            fileWorkspacePath={fileWorkspacePath}
            fileWorkspaceIdentity={fileWorkspaceIdentity}
            fileSourceFolderPaths={fileSourceFolderPaths}
            taskId={taskId}
            skillCatalogSessionId={skillCatalogSessionId}
            inputTestId={inputTestId}
            editorApiRef={resolvedInputApiRef}
            promptHistory={promptHistory}
            compactPlaceholder={compactPlaceholder}
            onWhiteboardMentionSelected={onWhiteboardMentionSelected}
            onPaste={onPaste}
            excludedSlashCommandNames={excludedSlashCommandNames}
            appSlashCommands={appSlashCommands}
            enableMentionPanel={enableMentionPanel}
            enableSlashPanel={enableSlashPanel}
          />
        </DispatchMentionContext.Provider>
        <div
          ref={toolbarRef}
          data-composer-toolbar
          // 系统横向滚动条曾增加左侧工具区高度，items-end 把发送/停止挤到模型控件下方。
          // 隐去滚动条家具并统一居中，保留原生横扫/触摸/Tab 的溢出访问。
          className={cn("group/toolbar flex items-center", trailingActions ? "gap-1" : "gap-3")}
        >
          <div
            className="scrollbar-hide min-w-0 flex-1 overflow-x-auto overscroll-x-contain"
            data-composer-leading-actions
            role="group"
            aria-label={intl.formatMessage({ id: "chat.composer.toolbarActions" })}
          >
            <div className="flex w-max min-w-full items-center gap-1" data-composer-leading-content>
              {hasActionMenu ? (
                <ChatPromptActionMenu
                  actionMenuTitle={actionMenuTitle}
                  excludedSlashCommandNames={excludedSlashCommandNames}
                  attachmentAction={attachmentAction}
                  disabled={disabled}
                  disabledReason={disabledReason}
                  inputApiRef={resolvedInputApiRef}
                  workspacePath={workspacePath}
                  workspaceIdentity={workspaceIdentity}
                  sessionId={taskId}
                  container={triggerPanelContainer ?? formElement}
                  showPlugins={enableMentionPanel !== false}
                  showQuickCommands={enableActionMenuQuickCommands}
                />
              ) : null}
              {/* 权限/模式选择曾作为 leadingActions 先于动作菜单渲染，导致常驻顺序与产品规范相反。*/}
              {leadingActions}
              {onModeSwitchContainerChange ? (
                <span ref={onModeSwitchContainerChange} className="flex shrink-0 items-center" />
              ) : null}
              {trailingActions ? (
                <span
                  className={cn(
                    "flex items-center gap-1",
                    presentation === "prompt-bar" ? "min-w-0 flex-1" : "ml-auto shrink-0",
                  )}
                  data-composer-config-actions
                >
                  {trailingActions}
                </span>
              ) : null}
            </div>
          </div>
          <div
            className="ml-auto flex shrink-0 items-center justify-end gap-1.5"
            data-composer-trailing-actions
          >
            {onCancel && cancelLabel ? (
              <ControlHintTooltip title={cancelLabel} shortcut="Esc">
                <Button
                  type="button"
                  variant="ghost"
                  size={isInlineEdit ? "default" : "icon-lg"}
                  onClick={onCancel}
                  disabled={submitting}
                  data-testid={cancelTestId}
                  aria-label={cancelLabel}
                  className={isInlineEdit ? "composer-inline-edit-cancel" : undefined}
                >
                  {isInlineEdit ? cancelLabel : <XIcon className="size-4" />}
                  {isInlineEdit ? null : <span className="sr-only">{cancelLabel}</span>}
                </Button>
              </ControlHintTooltip>
            ) : null}
            {betweenCancelAndSubmitAction}
            {submitControl ?? (
              <ControlHintTooltip title={submitLabel} shortcut={enterSubmits ? "Enter" : undefined}>
                <Button
                  type="submit"
                  size="icon-md"
                  disabled={submitDisabled}
                  data-testid={submitTestId ?? TID_CHAT_SEND_BUTTON}
                  aria-label={submitLabel}
                  className="composer-submit-primary gap-1 rounded-lg bg-brand text-ui-base text-foreground-inverse hover:bg-brand/80"
                >
                  {submitting ? <Spinner className="size-4" /> : <ArrowUpIcon className="size-4" />}
                  <span className="sr-only">{submitLabel}</span>
                </Button>
              </ControlHintTooltip>
            )}
          </div>
        </div>
        {statusBarPosition === "inside" && onStatusBarContainerChange ? (
          <div
            ref={onStatusBarContainerChange}
            className={cn(
              "-mx-1 -mb-1 -mt-2 min-w-0",
              reserveStatusBarSlot ? "min-h-[1.375rem]" : "empty:hidden",
            )}
            data-composer-statusbar-slot="inside"
          />
        ) : null}
      </div>
      {statusBarPosition === "below" && onStatusBarContainerChange ? (
        <div
          ref={onStatusBarContainerChange}
          className={cn("min-w-0", reserveStatusBarSlot ? "min-h-[1.625rem]" : "empty:hidden")}
          data-composer-statusbar-slot="below"
        />
      ) : null}
    </form>
  );
}
