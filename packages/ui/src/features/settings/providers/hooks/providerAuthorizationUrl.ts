import { useCallback, useEffect, useRef, useState } from "react";
import type { IPlatformService } from "@lcode/shared";

/**
 * 仅允许授权驱动返回的 HTTP(S) 地址用于打开浏览器、展示或写入剪贴板，
 * 阻止自定义协议伪装为系统命令入口。
 */
export function parseSafeAuthorizationUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * 优先走 IPlatformService.writeClipboardText，回退至 navigator.clipboard，
 * 并在局域网纯 HTTP 手机远控等非安全上下文下使用隐藏 textarea 兼容复制。
 */
export async function writeAuthorizationClipboardText(
  platform: Pick<IPlatformService, "writeClipboardText">,
  text: string,
): Promise<void> {
  if (!text) throw new Error("empty_clipboard_text");
  if (platform.writeClipboardText) {
    await platform.writeClipboardText(text);
    return;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document !== "undefined") {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    try {
      textarea.focus();
      textarea.select();
      if (document.execCommand("copy")) return;
    } finally {
      textarea.remove();
    }
  }
  throw new Error("clipboard_unavailable");
}

export function useAuthorizationLinkActions(platform: IPlatformService, onActionError: () => void) {
  const [copiedKind, setCopiedKind] = useState<"link" | "code" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetCopied = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCopiedKind(null);
  }, []);

  useEffect(() => () => resetCopied(), [resetCopied]);

  const markCopied = useCallback((kind: "link" | "code") => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setCopiedKind(kind);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopiedKind(null);
    }, 2000);
  }, []);

  const openBrowser = useCallback(
    (url: string | undefined) => {
      if (!url) return;
      const safeUrl = parseSafeAuthorizationUrl(url);
      if (!safeUrl) {
        onActionError();
        return;
      }
      try {
        platform.openExternal(safeUrl);
      } catch {
        onActionError();
      }
    },
    [onActionError, platform],
  );

  const copyLink = useCallback(
    async (url: string | undefined, silentError = false): Promise<boolean> => {
      const safeUrl = parseSafeAuthorizationUrl(url);
      if (!safeUrl) {
        if (!silentError) onActionError();
        return false;
      }
      try {
        await writeAuthorizationClipboardText(platform, safeUrl);
        markCopied("link");
        return true;
      } catch {
        if (!silentError) onActionError();
        return false;
      }
    },
    [markCopied, onActionError, platform],
  );

  const copyDeviceCode = useCallback(
    async (deviceCode: string | undefined): Promise<boolean> => {
      const trimmed = deviceCode?.trim();
      if (!trimmed) return false;
      try {
        await writeAuthorizationClipboardText(platform, trimmed);
        markCopied("code");
        return true;
      } catch {
        onActionError();
        return false;
      }
    },
    [markCopied, onActionError, platform],
  );

  return { copiedKind, resetCopied, openBrowser, copyLink, copyDeviceCode };
}
