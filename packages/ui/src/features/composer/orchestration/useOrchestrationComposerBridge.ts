import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { LexicalChatInputHandle } from "@/features/composer/LexicalChatInput.js";
import type { OrchestrationAttachmentMeta } from "./orchestrationDraft.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";

export function useOrchestrationAttachmentsSnapshot<
  T extends { id: string; filename: string; objectUrl?: string; mimeType: string },
>(attachments: readonly T[], isImage: (item: T) => boolean) {
  return useMemo<{ items: OrchestrationAttachmentMeta[]; ids: string[] }>(
    () => ({
      items: attachments.map((att) => ({
        id: att.id,
        filename: att.filename,
        objectUrl: att.objectUrl,
        isImage: isImage(att),
      })),
      ids: attachments.map((att) => att.id),
    }),
    [attachments, isImage],
  );
}

/**
 * 唯一富文本主输入框与任务编排状态之间的同步桥接：
 * - 点击步骤卡片/新增步骤/返回总需求时，同步切换底部 Lexical 编辑器正文与焦点；
 * - 编辑具体步骤时，编辑器输入实时写回该步骤 task（不覆盖总需求草稿），新加附件自动归属该步骤；
 * - 动态提供与当前聚焦目标一致的占位符文案，彻底消除「多输入框不知哪个生效」的困惑。
 */
export function useOrchestrationComposerBridge(params: {
  inputApiRef: RefObject<LexicalChatInputHandle | null>;
  updateText: (value: string) => void;
}) {
  const { inputApiRef, updateText } = params;
  const activeTargetRef = useRef<"goal" | string>("goal");
  const t = useDispatchLabels();

  const onTargetSwitch = useCallback(
    (nextTarget: "goal" | string, nextText: string) => {
      activeTargetRef.current = nextTarget;
      updateText(nextText);
      inputApiRef.current?.setText(nextText);
      inputApiRef.current?.focus();
    },
    [inputApiRef, updateText],
  );

  const handleEditorChange = useCallback(
    (
      orchestration: ComposerOrchestration,
      value: string,
      onGoalChange: (nextValue: string) => void,
    ) => {
      const target = orchestration.enabled ? activeTargetRef.current : "goal";
      if (target !== "goal") {
        updateText(value);
        orchestration.updateTaskInline(target, (current) =>
          current.task === value ? current : { ...current, task: value },
        );
        return;
      }
      onGoalChange(value);
    },
    [updateText],
  );

  const resolvePlaceholder = useCallback(
    (orchestration: ComposerOrchestration, defaultPlaceholder: string): string => {
      if (!orchestration.enabled) return defaultPlaceholder;
      if (orchestration.activeTargetInfo) {
        return t("placeholderStep", { executor: orchestration.activeTargetInfo.executorLabel });
      }
      if (orchestration.tasks.length === 0) return t("placeholderEmpty");
      return t("placeholderGoal");
    },
    [t],
  );

  const resolveEffectiveGoalText = useCallback(
    (orchestration: ComposerOrchestration, submittedEditorText: string): string => {
      if (orchestration.enabled && activeTargetRef.current !== "goal") {
        return orchestration.goalText;
      }
      return submittedEditorText;
    },
    [],
  );

  return {
    activeTargetRef,
    onTargetSwitch,
    handleEditorChange,
    resolvePlaceholder,
    resolveEffectiveGoalText,
  };
}

/** 监听附件增删：在编辑某步骤时新粘贴/上传的附件自动归属该步骤；删除附件时同步清理归属。 */
export function useOrchestrationAttachmentAutoBind(
  orchestration: ComposerOrchestration,
  attachmentIds: readonly string[],
  activeTargetRef: RefObject<"goal" | string>,
) {
  const seenAttachmentIdsRef = useRef<Set<string>>(new Set());
  const seenScopeKeyRef = useRef<string | null>(null);
  const { key, enabled, editingTarget, bindAttachmentToActiveTarget, pruneAttachments } =
    orchestration;

  useEffect(() => {
    activeTargetRef.current = enabled ? editingTarget : "goal";
  }, [activeTargetRef, editingTarget, enabled]);

  useEffect(() => {
    if (seenScopeKeyRef.current !== key) {
      seenScopeKeyRef.current = key;
      seenAttachmentIdsRef.current = new Set(attachmentIds);
      return;
    }
    const prev = seenAttachmentIdsRef.current;
    const current = new Set(attachmentIds);
    if (enabled && editingTarget !== "goal") {
      for (const id of attachmentIds) {
        if (!prev.has(id)) {
          bindAttachmentToActiveTarget(id);
        }
      }
    }
    if ([...prev].some((id) => !current.has(id))) {
      pruneAttachments(attachmentIds);
    }
    seenAttachmentIdsRef.current = current;
  }, [attachmentIds, bindAttachmentToActiveTarget, editingTarget, enabled, key, pruneAttachments]);
}
