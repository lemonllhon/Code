export const EDITOR_OWNER_DOCUMENT_LEAVING = "lcode-editor-owner-document-leaving";
export const EDITOR_OWNER_DOCUMENT_CHANGED = "lcode-editor-owner-document-changed";

/** 仅在实际跨 document 移动后通知现有 editor；不重挂组件或重建草稿。 */
export function prepareEditorOwnerDocumentMove(
  container: HTMLElement,
  destination: Document,
): () => void {
  if (container.ownerDocument === destination) return () => {};
  const roots = [...container.querySelectorAll<HTMLElement>('[data-lexical-editor="true"]')];
  for (const root of roots) root.dispatchEvent(new Event(EDITOR_OWNER_DOCUMENT_LEAVING));
  return () => {
    for (const root of roots) root.dispatchEvent(new Event(EDITOR_OWNER_DOCUMENT_CHANGED));
  };
}
