import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  EDITOR_OWNER_DOCUMENT_CHANGED,
  EDITOR_OWNER_DOCUMENT_LEAVING,
} from "./editorOwnerDocument.js";

export function ComposerOwnerDocumentPlugin() {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    let movingRoot: HTMLElement | null = null;
    const reconnect = () => {
      const root = movingRoot;
      if (!root) return;
      root.removeEventListener(EDITOR_OWNER_DOCUMENT_CHANGED, reconnect);
      movingRoot = null;
      editor.setRootElement(root);
    };
    const detach = () => {
      const root = editor.getRootElement();
      if (!root) return;
      // 根因：Lexical 在 setRootElement 时缓存 window 和 selectionchange 监听。
      // 必须在 adopt 前解绑旧 document 的监听、adopt 后重绑；否则移除监听时已查到新 document，造成旧选区监听残留。
      movingRoot = root;
      editor.setRootElement(null);
      root.addEventListener(EDITOR_OWNER_DOCUMENT_CHANGED, reconnect);
    };
    let currentRoot: HTMLElement | null = null;
    const unregister = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener(EDITOR_OWNER_DOCUMENT_LEAVING, detach);
      currentRoot = root;
      root?.addEventListener(EDITOR_OWNER_DOCUMENT_LEAVING, detach);
    });
    return () => {
      currentRoot?.removeEventListener(EDITOR_OWNER_DOCUMENT_LEAVING, detach);
      movingRoot?.removeEventListener(EDITOR_OWNER_DOCUMENT_CHANGED, reconnect);
      unregister();
    };
  }, [editor]);
  return null;
}
