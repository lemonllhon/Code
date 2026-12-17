import { useCallback, useEffect, useState } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
} from "lexical";
import { LoaderIcon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

/** 灰字是 DOM overlay；有建议时 Tab/空格/回车或触屏按钮填入正式正文，无建议时 Tab 在空框主动请求一次。 */
export function ComposerPredictionPlugin({
  text,
  loading = false,
  canRequest = false,
  disabled,
  onRequest,
  onDismiss,
}: {
  text?: string;
  loading?: boolean;
  canRequest?: boolean;
  disabled?: boolean;
  onRequest?: () => boolean;
  onDismiss?: () => void;
}) {
  const [editor] = useLexicalComposerContext();
  const { intl } = useLCodeIntl();
  const [empty, setEmpty] = useState(true);
  const [composing, setComposing] = useState(false);

  const isEmptyCollapsedInUpdate = useCallback(() => {
    if (disabled || editor.isComposing()) return false;
    const root = $getRoot();
    const selection = $getSelection();
    return !(
      root.getTextContentSize() ||
      (selection && (!$isRangeSelection(selection) || !selection.isCollapsed()))
    );
  }, [disabled, editor]);

  const acceptInUpdate = useCallback(() => {
    if (!text || !isEmptyCollapsedInUpdate()) return false;
    const root = $getRoot();
    root.clear();
    root.append($createParagraphNode().append($createTextNode(text)));
    root.getLastChild()?.selectEnd();
    return true;
  }, [isEmptyCollapsedInUpdate, text]);

  // 接受建议仅写入编辑器令 empty 变 false 从而隐藏灰字，不调用 onDismiss 销毁同轮缓存；
  // 这样用户清空输入后仍可重新看到本轮建议。
  const accept = useCallback(() => {
    let accepted = false;
    editor.update(
      () => {
        accepted = acceptInUpdate();
      },
      { discrete: true },
    );
    return accepted;
  }, [acceptInUpdate, editor]);

  useEffect(() => {
    editor.getEditorState().read(() => {
      setEmpty($getRoot().getTextContentSize() === 0);
    });
    return editor.registerUpdateListener(({ editorState }) => {
      editorState.read(() => {
        setEmpty($getRoot().getTextContentSize() === 0);
      });
    });
  }, [editor]);

  useEffect(() => {
    const tab = editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        // command 已在 Lexical update 内；有灰字时同步接受并阻止移焦，无灰字且允许手动请求时原地触发一次请求。
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
          return false;
        }
        if (text) {
          if (!acceptInUpdate()) return false;
          event.preventDefault();
          return true;
        }
        if ((canRequest || loading) && isEmptyCollapsedInUpdate() && onRequest?.()) {
          event.preventDefault();
          return true;
        }
        return false;
      },
      COMMAND_PRIORITY_LOW,
    );
    const enter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        // KeyboardPlugin 以 HIGH 优先级处理发送；在空输入框有灰字建议时用 CRITICAL 先行承接无修饰回车，
        // 把灰色建议 materialize 为可编辑正文，再按回车即可正常发送。
        if (
          !event ||
          event.shiftKey ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.isComposing ||
          !acceptInUpdate()
        ) {
          return false;
        }
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    );
    const escape = editor.registerCommand(
      KEY_ESCAPE_COMMAND,
      (event) => {
        if (
          (!text && !loading) ||
          disabled ||
          !empty ||
          editor.isComposing() ||
          event.isComposing
        ) {
          return false;
        }
        onDismiss?.();
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_LOW,
    );
    return () => {
      tab();
      enter();
      escape();
    };
  }, [
    acceptInUpdate,
    canRequest,
    disabled,
    editor,
    empty,
    isEmptyCollapsedInUpdate,
    loading,
    onDismiss,
    onRequest,
    text,
  ]);

  useEffect(() => {
    const onCompositionStart = () => setComposing(true);
    const onCompositionEnd = () => setComposing(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.key !== " " && event.code !== "Space") ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing
      ) {
        return;
      }
      if (accept()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const unregister = editor.registerRootListener((root, previousRoot) => {
      previousRoot?.removeEventListener("compositionstart", onCompositionStart);
      previousRoot?.removeEventListener("compositionend", onCompositionEnd);
      previousRoot?.removeEventListener("keydown", onKeyDown);
      root?.addEventListener("compositionstart", onCompositionStart);
      root?.addEventListener("compositionend", onCompositionEnd);
      root?.addEventListener("keydown", onKeyDown);
    });
    return () => {
      unregister();
      const root = editor.getRootElement();
      root?.removeEventListener("compositionstart", onCompositionStart);
      root?.removeEventListener("compositionend", onCompositionEnd);
      root?.removeEventListener("keydown", onKeyDown);
    };
  }, [accept, editor]);

  if (disabled || !empty || composing) return null;
  if (!text) {
    if (!loading) return null;
    return (
      <div
        data-testid="composer-prediction-loading"
        role="status"
        aria-live="polite"
        className="pointer-events-none absolute inset-x-0 top-0 flex min-h-10 items-start gap-2 text-left text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe leading-5 text-foreground-subtlest"
      >
        <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
          <LoaderIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin text-foreground-subtlest"
          />
          <span className="truncate">
            {intl.formatMessage({ id: "chat.composer.predictionLoading" })}
          </span>
        </span>
      </div>
    );
  }
  return (
    <div
      data-testid="composer-prediction"
      // 整层按钮曾把普通聚焦点击当成接受，并挡住编辑器；正文与提示必须让指针穿透。
      // 使用 text-foreground-subtlest 与占位文字同级淡灰，避免与正式黑色输入混淆。
      className="pointer-events-none absolute inset-x-0 top-0 flex min-h-10 items-start gap-2 text-left text-ui-base [@media(hover:none)_and_(pointer:coarse)]:text-mobile-input-safe leading-5 text-foreground-subtlest"
    >
      <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap">{text}</span>
      <kbd
        aria-hidden="true"
        className="shrink-0 rounded border border-border/80 px-1.5 text-ui-xs text-foreground-subtlest [@media(pointer:coarse)]:hidden"
      >
        {intl.formatMessage({ id: "chat.composer.predictionKeyHint" })}
      </kbd>
      <button
        type="button"
        data-testid="composer-prediction-accept"
        aria-label={`${intl.formatMessage({ id: "chat.composer.predictionAccept" })}: ${text}`}
        className="pointer-events-auto hidden min-h-10 shrink-0 items-center rounded border border-border px-2 text-ui-xs text-foreground-subtle outline-none focus-visible:ring-2 focus-visible:ring-border-hover [@media(pointer:coarse)]:inline-flex"
        onPointerDown={(event) => event.preventDefault()}
        onClick={accept}
      >
        {intl.formatMessage({ id: "chat.composer.predictionAccept" })}
      </button>
    </div>
  );
}
