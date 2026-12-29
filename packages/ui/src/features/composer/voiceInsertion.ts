import {
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  type EditorState,
  type LexicalEditor,
  type RangeSelection,
} from "lexical";
import { $getPromptMarkdown } from "@/features/composer/mentions/promptSerialization.js";

export interface ComposerVoiceSelectionSnapshot {
  editorState: EditorState;
  text: string;
  anchorKey: string | null;
  anchorOffset: number;
  focusKey: string | null;
  focusOffset: number;
  capturedAtMs: number;
}

/** 捕获听写开始瞬间的选区与正文快照，用于结束后判断是否发生并发编辑或光标移动。 */
export function captureEditorVoiceSnapshot(editor: LexicalEditor): ComposerVoiceSelectionSnapshot {
  const editorState = editor.getEditorState();
  return editorState.read(() => {
    const selection = $getSelection();
    if ($isRangeSelection(selection)) {
      return {
        editorState,
        text: $getPromptMarkdown(),
        anchorKey: selection.anchor.key,
        anchorOffset: selection.anchor.offset,
        focusKey: selection.focus.key,
        focusOffset: selection.focus.offset,
        capturedAtMs: Date.now(),
      };
    }
    return {
      editorState,
      text: $getPromptMarkdown(),
      anchorKey: null,
      anchorOffset: 0,
      focusKey: null,
      focusOffset: 0,
      capturedAtMs: Date.now(),
    };
  });
}

/** 判定当前编辑器正文或光标/选区相对于快照是否发生变化。 */
export function hasEditorChangedSinceVoiceSnapshot(
  editor: LexicalEditor,
  snapshot: ComposerVoiceSelectionSnapshot,
): boolean {
  return editor.getEditorState().read(() => {
    if ($getPromptMarkdown() !== snapshot.text) {
      return true;
    }
    if (snapshot.anchorKey === null || snapshot.focusKey === null) {
      return false;
    }
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) {
      return true;
    }
    return (
      selection.anchor.key !== snapshot.anchorKey ||
      selection.anchor.offset !== snapshot.anchorOffset ||
      selection.focus.key !== snapshot.focusKey ||
      selection.focus.offset !== snapshot.focusOffset
    );
  });
}

function restoreRangeSelectionIfValid(
  snapshot: ComposerVoiceSelectionSnapshot,
): RangeSelection | null {
  const cloned = snapshot.editorState.read(() => $getSelection()?.clone() ?? null);
  if (
    $isRangeSelection(cloned) &&
    $getNodeByKey(cloned.anchor.key) &&
    $getNodeByKey(cloned.focus.key)
  ) {
    $setSelection(cloned);
    return cloned;
  }
  return null;
}

/**
 * 通过单次 Lexical 事务插入纯文本：保留附件、提及和其他段落，支持一次撤销。
 * mode = "snapshot" 优先恢复听写开始时选区；mode = "cursor" 在用户解决冲突后插入到当前光标处。
 */
export function insertVoicePlainText(
  editor: LexicalEditor,
  text: string,
  options: { mode: "snapshot" | "cursor"; snapshot?: ComposerVoiceSelectionSnapshot },
): void {
  if (!text) return;
  editor.update(
    () => {
      let target: RangeSelection | null = null;
      if (options.mode === "snapshot" && options.snapshot) {
        target = restoreRangeSelectionIfValid(options.snapshot);
      }
      if (!target) {
        const current = $getSelection();
        if ($isRangeSelection(current)) {
          target = current;
        }
      }
      if (!target) {
        target = $getRoot().selectEnd();
      }
      if ($isRangeSelection(target)) {
        target.insertNodes([$createTextNode(text)]);
      }
    },
    { discrete: true },
  );
}

export interface EditorVoiceHandleMethods {
  captureVoiceSnapshot: () => ComposerVoiceSelectionSnapshot;
  hasChangedSinceVoiceSnapshot: (snapshot: ComposerVoiceSelectionSnapshot) => boolean;
  insertVoiceText: (
    text: string,
    options: { mode: "snapshot" | "cursor"; snapshot?: ComposerVoiceSelectionSnapshot },
  ) => void;
  isComposing: () => boolean;
}

export function createEditorVoiceHandleMethods(editor: LexicalEditor): EditorVoiceHandleMethods {
  return {
    captureVoiceSnapshot: () => captureEditorVoiceSnapshot(editor),
    hasChangedSinceVoiceSnapshot: (snapshot) =>
      hasEditorChangedSinceVoiceSnapshot(editor, snapshot),
    insertVoiceText: (text, options) => insertVoicePlainText(editor, text, options),
    isComposing: () => editor.isComposing(),
  };
}
