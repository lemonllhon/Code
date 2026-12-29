import { useCallback, useLayoutEffect, useRef } from "react";

// 右栏布局更新会重新生成工作区回调。文档渲染器若直接依赖该引用，
// DOCX 会重新解析，PPTX 会销毁当前页。点击时才读取已提交的最新回调。
export function useDocumentLinkOpener(onOpen?: (url: string) => void) {
  const current = useRef(onOpen);
  useLayoutEffect(() => {
    current.current = onOpen;
  }, [onOpen]);
  const open = useCallback((url: string) => current.current?.(url), []);
  return onOpen ? open : undefined;
}
