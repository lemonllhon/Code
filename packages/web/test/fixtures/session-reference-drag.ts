import { useEffect, useRef } from "react";
import type { ConversationDropTargetController } from "@/features/composer/core/conversationDropTarget.js";
import {
  SESSION_REFERENCE_DRAG_MIME,
  clearActivePointerSessionReference,
  createSessionReferenceDragPayload,
  finishSessionReferencePointerDrag,
  registerSessionReferencePointerTarget,
  serializeSessionReferenceDragPayload,
  setActivePointerSessionReference,
  updateSessionReferencePointerDrag,
} from "@/features/conversation/workbench/sessionReferenceDragDrop.js";

export function useSessionReferenceDragFixture(
  enabled: boolean,
  controller: ConversationDropTargetController | null,
) {
  const current = useRef(controller);
  current.current = controller;
  useEffect(() => {
    if (!enabled) return;
    const element = document.querySelector("main")!;
    const unregister = registerSessionReferencePointerTarget({
      id: "reference-fixture",
      element,
      onMove: (...args) => current.current?.onPointerDragMove?.(...args),
      onLeave: (...args) => current.current?.onPointerDragLeave?.(...args),
      onDrop: (...args) => current.current?.onPointerDrop?.(...args) ?? false,
    });
    let payload: ReturnType<typeof createSessionReferenceDragPayload> = null;
    Object.assign(globalThis, {
      __sessionReferenceDrag: {
        begin(input: Parameters<typeof createSessionReferenceDragPayload>[0]) {
          payload = createSessionReferenceDragPayload(input);
          if (!payload) throw new Error("invalid reference fixture source");
          setActivePointerSessionReference(payload);
        },
        native(type: "dragover" | "drop") {
          const dataTransfer = new DataTransfer();
          // dragover 模拟 protected mode；drop 必须携带完整 MIME 正文。
          dataTransfer.setData(
            SESSION_REFERENCE_DRAG_MIME,
            type === "drop" ? serializeSessionReferenceDragPayload(payload!) : "",
          );
          element.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
          );
        },
        pointerMove: () => updateSessionReferencePointerDrag(100, 100),
        pointerDrop: () =>
          finishSessionReferencePointerDrag(payload!.nonce, { clientX: 100, clientY: 100 }),
        end() {
          clearActivePointerSessionReference(payload?.nonce);
          window.dispatchEvent(new Event("dragend"));
        },
      },
    });
    return unregister;
  }, [enabled]);
}
