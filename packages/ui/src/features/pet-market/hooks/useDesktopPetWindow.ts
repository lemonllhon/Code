import { useEffect, useState } from "react";
import { useAttachedQuickWindow } from "@/features/command-center/hooks/useAttachedQuickWindow.js";

export function useDesktopPetWindow(options: {
  id: string;
  interactiveTargetId?: string;
  enabled: boolean;
  suspended?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  const native = useAttachedQuickWindow({
    ...options,
    targetKey: options.id,
    kind: "pet",
    onHide: () => setDismissed(true),
  });
  // 快捷对话临时接管呈现，不应写入用户主动关闭的 dismissed 偏好。
  const visible = options.enabled && !dismissed && !options.suspended;
  useEffect(() => {
    if (visible && options.interactiveTargetId) native.open();
  }, [visible, options.interactiveTargetId, native.open]);
  return { ...native, visible, dismiss: () => setDismissed(true) };
}
