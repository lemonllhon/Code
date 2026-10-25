import { useEffect, useLayoutEffect, useState } from "react";
import { useAttachedQuickWindow } from "./useAttachedQuickWindow.js";

export function useDesktopPetWindow(options: {
  id: string;
  targetKey: string;
  ready: boolean;
  enabled: boolean;
  suspended?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [failed, setFailed] = useState(false);
  const native = useAttachedQuickWindow({
    ...options,
    kind: "pet",
    onHide: () => setDismissed(true),
  });
  // 快捷对话临时接管呈现，不应写入用户主动关闭的 dismissed 偏好。
  const visible = options.enabled && options.ready && !dismissed && !options.suspended;
  useEffect(() => {
    if (visible) setFailed(!native.open());
  }, [visible, native.open]);
  useLayoutEffect(() => {
    if (!native.session) return;
    if (visible) native.show();
    else native.hide();
  }, [visible, native.session, native.show, native.hide]);
  const show = () => {
    setDismissed(false);
    if (options.ready && options.enabled && !options.suspended) {
      const opened = native.open();
      setFailed(!opened);
      if (opened && native.session) native.show();
    }
  };
  return { ...native, visible, failed, hide: () => setDismissed(true), show };
}
