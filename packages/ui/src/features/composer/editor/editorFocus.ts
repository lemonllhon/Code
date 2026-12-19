import { SKIP_DOM_SELECTION_TAG, type LexicalEditor } from "lexical";
import {
  createContext,
  useCallback,
  useContext,
  type RefObject,
  type KeyboardEventHandler,
} from "react";
import { isCoarseTouchDevice } from "@/shared/lib/pickerFocus.js";
import { PROGRAMMATIC_UPDATE_TAG } from "@/features/settings/general/model/editorUpdateTags.js";

export const PromptEditorFocusRef = createContext<RefObject<{ focus(): void } | null> | null>(null);

export function useEditorCancelShortcut(
  onCancel: (() => void) | undefined,
  submitting: boolean,
): KeyboardEventHandler<HTMLFormElement> {
  return useCallback(
    (event) => {
      if (event.key !== "Escape" || !onCancel || submitting) {
        return;
      }

      // Dialog 通过 React Portal 挂载时，Esc 关闭弹窗的事件仍会沿组件树
      // 冒泡到行内编辑 form；弹窗已消费这次交互，不能再把消息编辑一并取消。
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('[role="dialog"]'))
      ) {
        return;
      }

      // 交互说明：用户消息 edit 是临时编辑态，Esc 应等价于点击取消，方便键盘流快速退出。
      event.preventDefault();
      onCancel();
    },
    [onCancel, submitting],
  );
}

export function useRestorePromptEditorFocus() {
  const editorRef = useContext(PromptEditorFocusRef);
  return useCallback(() => editorRef?.current?.focus(), [editorRef]);
}

export function runAfterFrame(callback: () => void) {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(callback);
    return;
  }
  callback();
}

/** 显隐由宿主拥有；这里仅在实际执行输入焦点/选区更新时读取 DOM 投影。 */
export function isEditorSurfaceHidden(element: HTMLElement | null): boolean {
  if (
    !element ||
    !element.isConnected ||
    element.closest('[inert], [hidden], [aria-hidden="true"]') ||
    element.getClientRects().length === 0
  )
    return true;
  const view = element.ownerDocument.defaultView;
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = view?.getComputedStyle(current);
    if (style?.visibility === "hidden" || style?.opacity === "0") return true;
  }
  return false;
}

export function getProgrammaticEditorUpdateTags(
  editor: Pick<LexicalEditor, "getRootElement">,
): string[] {
  const root = editor.getRootElement();
  // setText/mention 恢复会 selectEnd；仅关掉 Composer autofocus 仍会由 Lexical DOM 选区唤起键盘。
  // 不聚焦的手机和 inert 表面跳过 DOM 选区，不跳过内容更新，也不 blur 正在主动输入的用户。
  const skipSelection =
    isEditorSurfaceHidden(root) ||
    (isCoarseTouchDevice() && !root?.contains(root.ownerDocument.activeElement));
  return skipSelection
    ? [PROGRAMMATIC_UPDATE_TAG, SKIP_DOM_SELECTION_TAG]
    : [PROGRAMMATIC_UPDATE_TAG];
}

export function focusEditorIfVisible(
  editor: Pick<LexicalEditor, "getRootElement" | "focus">,
): void {
  if (!isEditorSurfaceHidden(editor.getRootElement())) editor.focus();
}
